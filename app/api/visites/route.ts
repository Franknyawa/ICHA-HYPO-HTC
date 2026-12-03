import { NextRequest, NextResponse } from "next/server";
import { debutJour, finJour } from "@/lib/utils/periode";
import { prisma } from "@/lib/prisma";
import { requireAuth, requireAdmin } from "@/lib/auth/rbac";
import { handleApiError } from "@/lib/api-errors";
import { getPaginationParams, buildPaginatedResponse } from "@/lib/pagination";
import { createVisiteSchema } from "@/lib/validations/visite";
import { InsufficientStockError } from "@/lib/services/stock";
import { appliquerPrixNegocies, memoriserSurcharges, ROLES_PRIX_VENTE, surchargesValides } from "@/lib/services/prix-client";
import { journaliser } from "@/lib/services/journal";
import { construireForfaits, packDisponible } from "@/lib/services/forfaits";
import { enregistrerEchantillons } from "@/lib/services/echantillons";
import { texteLieu } from "@/lib/services/lieu-divers";
import { ajouterVentesDetail, obtenirClientDivers } from "@/lib/services/client-divers";
import { uploadPhoto, isTrustedPhotoUrl } from "@/lib/services/storage";
import type { Prisma } from "@prisma/client";

export const runtime = "nodejs";

/** Envoi identique à un enregistrement très récent du même commercial : on renvoie l'existant (anti-doublon). */
class DoublonEnvoi extends Error {
  constructor(public venteId: string | null, public visiteId: string | null) {
    super("Envoi déjà enregistré.");
  }
}
const FENETRE_DOUBLON_VENTE_MS = 15 * 60 * 1000;
const FENETRE_DOUBLON_CLIENT_MS = 48 * 60 * 60 * 1000;
const norm = (t?: string | null) => (t ?? "").trim().replace(/\s+/g, " ").toLowerCase();
const chiffres = (t?: string | null) => (t ?? "").replace(/\D/g, "");
const forfaitDe = (l: unknown) => {
  const f = l as { forfait?: string; bonusSachets?: number };
  return f.forfait ? { forfait: f.forfait, bonusSachets: f.bonusSachets ?? 0 } : {};
};

const signature = (l: { produitCode: string; nbCartons?: number | null; nbSachets?: number | null; nbFilets?: number | null }) =>
  `${l.produitCode}:${Number(l.nbCartons ?? 0)}:${Number(l.nbSachets ?? 0)}:${Number(l.nbFilets ?? 0)}`;

// Une visite saisie hors ligne est synchronisée plus tard : on tolère donc
// un passé assez long (60 jours), mais quasiment aucun futur (horloge d'un
// téléphone légèrement en avance).
const DATE_PASSE_MAX_MS = 60 * 24 * 60 * 60 * 1000;
const DATE_FUTURE_TOLEREE_MS = 10 * 60 * 1000;

export async function GET(req: NextRequest) {
  try {
    // Liste globale de toutes les visites : réservée à l'admin. L'app terrain
    // n'appelle jamais cette route (elle ne fait que POST), et un commercial
    // n'a pas à lire les visites de ses collègues.
    await requireAdmin();

    const sp = req.nextUrl.searchParams;
    const { page, pageSize, skip, take } = getPaginationParams(sp);

    const commercialId = sp.get("commercialId") ?? undefined;
    const binomeId = sp.get("binomeId") ?? undefined;
    const villeId = sp.get("villeId") ?? undefined;
    const dateFrom = sp.get("dateFrom") ?? undefined;
    const dateTo = sp.get("dateTo") ?? undefined;

    const where: Prisma.VisiteWhereInput = {
      ...(commercialId ? { commercialId } : {}),
      ...(binomeId ? { binomeId } : {}),
      ...(villeId ? { pointVente: { villeId } } : {}),
      ...(dateFrom || dateTo
        ? {
            dateVisite: {
              ...(dateFrom ? { gte: debutJour(dateFrom.slice(0, 10)) } : {}),
              ...(dateTo ? { lte: finJour(dateTo.slice(0, 10)) } : {}),
            },
          }
        : {}),
    };

    const [data, total] = await prisma.$transaction([
      prisma.visite.findMany({
        where,
        skip,
        take,
        orderBy: { dateVisite: "desc" },
        include: {
          pointVente: { select: { id: true, nom: true, villeId: true } },
          commercial: { select: { id: true, nom: true, prenom: true } },
          binome: { select: { id: true, nom: true } },
        },
      }),
      prisma.visite.count({ where }),
    ]);

    return NextResponse.json(buildPaginatedResponse(data, total, page, pageSize));
  } catch (error) {
    return handleApiError(error);
  }
}

export async function POST(req: NextRequest) {
  let uuidEnvoi: string | undefined;
  try {
    const session = await requireAuth();

    const json = await req.json().catch(() => null);
    const parsed = createVisiteSchema.safeParse(json);

    if (!parsed.success) {
      return NextResponse.json(
        { error: "Données invalides.", details: parsed.error.flatten() },
        { status: 400 }
      );
    }

    const input = parsed.data;
    uuidEnvoi = input.uuidClient;

    // Idempotence au niveau visite : si ce uuidClient a déjà été synchronisé
    // (ex. double envoi après coupure réseau), on renvoie l'existant sans
    // rien recréer — §15/16 doc infra.
    const existingVisite = await prisma.visite.findUnique({
      where: { uuidClient: input.uuidClient },
      include: { ventes: { include: { lignes: true, paiements: true } } },
    });
    if (existingVisite) {
      return NextResponse.json(existingVisite, { status: 200 });
    }

    // Client divers : pas de visite, idempotence sur l'identifiant de la vente.
    if (input.clientDivers && input.vente) {
      const dejaVente = await prisma.vente.findUnique({ where: { uuidClient: input.vente.uuidClient }, select: { id: true } });
      if (dejaVente) return NextResponse.json({ vente: dejaVente }, { status: 200 });
    }

    // --- Contrôles de plausibilité (après l'idempotence, pour ne jamais
    // refuser le rejeu d'une visite déjà enregistrée) -------------------
    const maintenant = Date.now();
    // Horloge du téléphone en avance : la visite est datée de maintenant au lieu d'être refusée.
    if (new Date(input.dateVisite).getTime() > maintenant) input.dateVisite = new Date(maintenant).toISOString();
    const dateVisiteMs = new Date(input.dateVisite).getTime();
    if (
      dateVisiteMs > maintenant + DATE_FUTURE_TOLEREE_MS ||
      dateVisiteMs < maintenant - DATE_PASSE_MAX_MS
    ) {
      return NextResponse.json(
        { error: "Date de visite invalide (dans le futur ou trop ancienne)." },
        { status: 400 }
      );
    }

    // Prix du carton modifié à la vente : réservé au superviseur / admin, pour un client existant.
    const surcharges = input.prixVente?.surcharges ?? [];
    if (surcharges.length > 0) {
      if (!ROLES_PRIX_VENTE.includes(session.role)) {
        return NextResponse.json({ error: "Seuls le superviseur et l'admin peuvent modifier le prix d'une vente." }, { status: 403 });
      }
      if (!input.pointVenteId || input.clientDivers) {
        return NextResponse.json({ error: "Le prix ne se modifie que pour un client existant." }, { status: 400 });
      }
      if (!surchargesValides(surcharges)) {
        return NextResponse.json({ error: "Un produit ne peut avoir qu'un seul prix." }, { status: 400 });
      }
    }

    // Client avec prix négociés (grossiste) : les prix et montants sont refixés ici, côté serveur.
    if (input.pointVenteId && !input.clientDivers) {
      if (input.vente) {
        const corrigees = await appliquerPrixNegocies(prisma, input.pointVenteId, input.vente.lignes, surcharges);
        if (corrigees) {
          input.vente.lignes = corrigees;
          input.vente.montantTotal = corrigees.reduce((t, l) => t + (l.montant ?? 0), 0);
          // Un acompte annoncé au vieux prix ne doit pas faire refuser la visite : on le ramène au total.
          if (input.vente.paiement && input.vente.paiement.montant > input.vente.montantTotal) input.vente.paiement.montant = input.vente.montantTotal;
        }
      }
      if (input.commande) {
        const corrigees = await appliquerPrixNegocies(prisma, input.pointVenteId, input.commande.lignes, surcharges);
        if (corrigees) {
          input.commande.lignes = corrigees;
          input.commande.montantTotal = corrigees.reduce((t, l) => t + (l.montant ?? 0), 0);
        }
      }
    }

    // Forfaits (pack de référencement, quart de carton) : lignes construites ICI, jamais reprises du navigateur.
    // Ils vont dans la vente de la visite, ou à défaut dans sa commande (réassort).
    let packHorsRegle = false;
    if (input.packReferencement || input.quartCarton) {
      const cible = input.vente ?? input.commande;
      if (!cible) {
        return NextResponse.json({ error: "Le pack et le quart de carton se prennent dans une vente ou une commande." }, { status: 400 });
      }
      let lignesForfait;
      try {
        lignesForfait = await construireForfaits(prisma, { pack: input.packReferencement, quart: input.quartCarton });
      } catch (e) {
        return NextResponse.json({ error: e instanceof Error ? e.message : "Forfait indisponible." }, { status: 400 });
      }
      // Pack déjà pris / client qui a déjà acheté : une vente synchronisée après coup est quand même enregistrée
      // (la marchandise est livrée), mais l'écart est tracé au journal.
      if (input.packReferencement && input.pointVenteId && !input.clientDivers) {
        packHorsRegle = !(await packDisponible(prisma, input.pointVenteId));
      }
      cible.lignes = [...cible.lignes, ...(lignesForfait as unknown as typeof cible.lignes)];
      const total = cible.lignes.reduce((t, l) => t + (l.montant ?? 0), 0);
      cible.montantTotal = total;
      if (input.vente && input.vente.paiement && input.vente.paiement.montant > total) input.vente.paiement.montant = total;
    }

    if (
      input.vente?.paiement &&
      input.vente.paiement.montant > input.vente.montantTotal + 0.01
    ) {
      return NextResponse.json(
        { error: "Le paiement ne peut pas dépasser le montant de la vente." },
        { status: 400 }
      );
    }

    if (input.photos.some((p) => !p.url.startsWith("data:") && !isTrustedPhotoUrl(p.url))) {
      return NextResponse.json({ error: "URL de photo non autorisée." }, { status: 400 });
    }

    // Photos reçues en data URL (repli hors ligne du formulaire) : envoyées
    // au stockage ICI, avant la transaction, pour ne jamais enregistrer
    // plusieurs centaines de Ko de base64 dans la table `photos`. Si le
    // stockage est indisponible, on garde le data URL plutôt que de perdre
    // la photo (comportement historique).
    const photosTraitees = await Promise.all(
      input.photos.map(async (p) => {
        const m = /^data:image\/(png|jpe?g);base64,/.exec(p.url);
        if (!m) return p;
        try {
          const ext = m[1] === "png" ? "png" : "jpg";
          const url = await uploadPhoto(p.url, `photos/${session.userId}/${p.uuidClient}.${ext}`);
          return { ...p, url };
        } catch (e) {
          console.error("Upload photo (repli serveur) échoué :", e);
          return p;
        }
      })
    );

    const result = await prisma.$transaction(
      async (tx) => {
      // 1. Point de vente — existant ou créé à la volée
      let pointVenteId = input.pointVenteId;

      if (!pointVenteId && input.clientDivers) {
        pointVenteId = await obtenirClientDivers(tx, session.userId);
      }

      if (!pointVenteId && input.nouveauPointVente) {
        const npv = input.nouveauPointVente;

        if (npv.uuidClient) {
          const existingPv = await tx.pointVente.findUnique({
            where: { id: npv.uuidClient },
          });
          if (existingPv) pointVenteId = existingPv.id;
        }

        // Même boutique ressaisie par le même commercial dans les 48 h (envoi recommencé sous un nouvel
        // identifiant) : on réutilise la fiche existante au lieu d'en créer une seconde.
        if (!pointVenteId) {
          const candidats = await tx.pointVente.findMany({
            where: {
              createdById: session.userId,
              villeId: npv.villeId,
              nom: { equals: npv.nom.trim(), mode: "insensitive" },
              archivedAt: null,
              createdAt: { gte: new Date(Date.now() - FENETRE_DOUBLON_CLIENT_MS) },
            },
            take: 5,
          });
          const tel = chiffres(npv.telephoneVendeur ?? npv.telephonePatron);
          const meme = candidats.find((c) => {
            const telC = chiffres(c.telephoneVendeur ?? c.telephonePatron);
            return norm(c.nom) === norm(npv.nom) && (!tel || !telC || tel === telC);
          });
          if (meme) pointVenteId = meme.id;
        }

        if (!pointVenteId) {
          // Quartier en texte libre : find-or-create sous la ville choisie.
          let quartierId: string | undefined;
          if (npv.quartierNom && npv.quartierNom.trim()) {
            const quartierNom = npv.quartierNom.trim().replace(/\s+/g, " ");
            const existingQuartier = await tx.quartier.findFirst({
              where: { villeId: npv.villeId, nom: { equals: quartierNom, mode: "insensitive" } },
            });
            quartierId = existingQuartier
              ? existingQuartier.id
              : (await tx.quartier.create({ data: { nom: quartierNom, villeId: npv.villeId } })).id;
          }

          const created = await tx.pointVente.create({
            data: {
              ...(npv.uuidClient ? { id: npv.uuidClient } : {}),
              nom: npv.nom,
              vendeur: npv.vendeur,
              telephoneVendeur: npv.telephoneVendeur,
              telephonePatron: npv.telephonePatron,
              repondantRole: npv.repondantRole,
              repondantFonction: npv.repondantFonction,
              patronNom: npv.patronNom,
              typeAutre: npv.typeAutre,
              villeId: npv.villeId,
              quartierId,
              repere: npv.repere,
              typeId: npv.typeId ?? npv.typesIds?.[0],
              typesIds: npv.typesIds ?? (npv.typeId ? [npv.typeId] : []),
              presentoir: npv.presentoir,
              latitude: input.latitude,
              longitude: input.longitude,
              precisionGps: input.precisionGps,
              createdById: session.userId,
            },
          });
          pointVenteId = created.id;
        }
      }

      if (!pointVenteId) {
        throw new Error("Point de vente manquant.");
      }

      // Le prix choisi devient le prix négocié du client pour les prochaines commandes (case cochée par l'admin / superviseur).
      if (input.prixVente?.garder && surcharges.length > 0) await memoriserSurcharges(tx, pointVenteId, surcharges, session.userId);

      // 1 bis. Même vente déjà enregistrée à l'instant (même commercial, même client, mêmes quantités) :
      // c'est un renvoi sous un autre identifiant, pas une nouvelle vente.
      if (input.vente && !input.clientDivers) {
        const recentes = await tx.vente.findMany({
          where: {
            commercialId: session.userId,
            pointVenteId,
            createdAt: { gte: new Date(Date.now() - FENETRE_DOUBLON_VENTE_MS) },
            uuidClient: { not: input.vente.uuidClient },
          },
          include: { lignes: { include: { produit: { select: { code: true } } } } },
          take: 10,
        });
        const voulue = input.vente.lignes.map(signature).sort().join("|");
        const doublon = recentes.find(
          (v) =>
            Math.abs(Number(v.montantTotal) - input.vente!.montantTotal) < 0.01 &&
            v.lignes.map((l) => signature({ produitCode: l.produit.code, nbCartons: l.nbCartons, nbSachets: l.nbSachets, nbFilets: l.nbFilets })).sort().join("|") === voulue
        );
        if (doublon) throw new DoublonEnvoi(doublon.id, doublon.visiteId ?? null);
      }

      // 2. Visite
      const visite = input.clientDivers ? null : await tx.visite.create({
        data: {
          uuidClient: input.uuidClient,
          commercialId: session.userId,
          // Le binôme vient TOUJOURS de la session : un client ne peut pas
          // attribuer sa visite (et donc ses chiffres d'objectifs) à un autre.
          binomeId: session.binomeId,
          pointVenteId,
          dateVisite: new Date(input.dateVisite),
          observation: input.observation,
          latitude: input.latitude,
          longitude: input.longitude,
          precisionGps: input.precisionGps,
        },
      });

      // 3. Photos
      if (visite && photosTraitees.length > 0) {
        await tx.photo.createMany({
          data: photosTraitees.map((p) => ({
            uuidClient: p.uuidClient,
            visiteId: visite.id,
            pointVenteId,
            url: p.url,
            type: p.type,
            uploadedById: session.userId,
          })),
          skipDuplicates: true,
        });
      }

      const lieu = input.clientDivers ? await texteLieu(tx, input.lieuDivers) : null;
      const produits = await tx.produit.findMany();
      const produitParCode = new Map(produits.map((p) => [p.code, p]));

      // 4. Vente (statistiques) + commande à valider ; aucun mouvement de stock ici
      let vente = null;
      let commandeDeVente: { id: string } | null = null;
      if (input.vente) {
        vente = await tx.vente.create({
          data: {
            uuidClient: input.vente.uuidClient,
            visiteId: visite?.id,
            lieu,
            pointVenteId,
            clientId: input.vente.clientId,
            commercialId: session.userId,
            // Date de la visite (et non de l'envoi) : une vente saisie hors ligne
            // et synchronisée le lendemain doit compter pour le bon jour.
            dateVente: new Date(input.dateVisite),
            montantTotal: input.vente.montantTotal,
            // Mode et montant DÉCLARÉS par le commercial : l'argent n'est
            // réellement encaissé (Paiement) que lorsque l'admin valide.
            modePaiement: input.vente.paiement?.modePaiement,
            montantAnnonce: input.vente.paiement?.montant,
            lignes: {
              create: input.vente.lignes.map((l) => {
                const produit = produitParCode.get(l.produitCode);
                if (!produit) throw new Error(`Produit inconnu : ${l.produitCode}`);
                return {
                  produitId: produit.id,
                  nbSachets: l.nbSachets,
                  nbFilets: l.nbFilets,
                  nbCartons: l.nbCartons,
                  prixSachet: l.prixSachet,
                  prixFilet: l.prixFilet,
                  prixCarton: l.prixCarton,
                  montant: l.montant ?? 0,
                  detail: l.detail,
                  ...forfaitDe(l),
                };
              }),
            },
          },
          include: { lignes: true },
        });

        // Chaque commande terrain devient aussi une commande à valider dans
        // le back office (l'admin autorise la livraison : le stock baisse à
        // ce moment-là, puis la créance arrive en caisse). La vente reste
        // l'enregistrement des statistiques.
        // Les ventes au détail (sachets / filets) ne vont pas sur la commande du client : elles sont
        // regroupées sur la facture unique « CLIENT DIVERS » de la journée.
        const lignesCommande = input.vente.lignes.filter((l) => !l.detail);
        const lignesDetail = input.vente.lignes.filter((l) => l.detail);
        if (lignesDetail.length > 0) {
          await ajouterVentesDetail(tx, {
            commercialId: session.userId,
            userId: session.userId,
            date: new Date(input.dateVisite),
            origine: {
              pointVenteNom: input.clientDivers ? null : (await tx.pointVente.findUnique({ where: { id: pointVenteId }, select: { nom: true } }))?.nom ?? null,
              venteId: vente.id,
              source: "Terrain",
              lieu,
            },
            lignes: lignesDetail.map((l) => {
              const produit = produitParCode.get(l.produitCode);
              if (!produit) throw new Error(`Produit inconnu : ${l.produitCode}`);
              return {
                produitId: produit.id,
                nbSachets: l.nbSachets,
                nbFilets: l.nbFilets,
                prixSachet: l.prixSachet ?? 0,
                prixFilet: l.prixFilet ?? 0,
                prixCarton: l.prixCarton ?? Number(produit.prixCarton),
                montant: l.montant ?? 0,
              };
            }),
          });
        }
        if (lignesCommande.length > 0) {
        commandeDeVente = await tx.commande.create({
          data: {
            uuidClient: `${input.vente.uuidClient}:cmd`,
            venteId: vente.id,
            pointVenteId,
            clientId: input.vente.clientId,
            commercialId: session.userId,
            dateCommande: new Date(input.dateVisite),
            montantTotal: lignesCommande.reduce((t, l) => t + (l.montant ?? 0), 0),
            modePaiement: input.vente.paiement?.modePaiement,
            lignes: {
              create: lignesCommande.map((l) => {
                const produit = produitParCode.get(l.produitCode);
                if (!produit) throw new Error(`Produit inconnu : ${l.produitCode}`);
                return {
                  produitId: produit.id,
                  nbSachets: l.nbSachets,
                  nbFilets: l.nbFilets,
                  nbCartons: l.nbCartons,
                  prixSachet: l.prixSachet,
                  prixFilet: l.prixFilet,
                  prixCarton: l.prixCarton,
                  montant: l.montant ?? 0,
                  detail: l.detail,
                  ...forfaitDe(l),
                };
              }),
            },
          },
          select: { id: true },
        });
        }
      }

      // 5. Commande (livraison future — distincte de la vente immédiate)
      let commande = null;
      if (input.commande) {
        commande = await tx.commande.create({
          data: {
            uuidClient: input.commande.uuidClient,
            pointVenteId,
            clientId: input.commande.clientId,
            commercialId: session.userId,
            dateCommande: new Date(input.dateVisite),
            montantTotal: input.commande.montantTotal ?? 0,
            modePaiement: input.commande.modePaiement,
            dateLivraisonPrevue: input.commande.dateLivraisonPrevue
              ? new Date(input.commande.dateLivraisonPrevue)
              : undefined,
            lignes: {
              create: input.commande.lignes.map((l) => {
                const produit = produitParCode.get(l.produitCode);
                if (!produit) throw new Error(`Produit inconnu : ${l.produitCode}`);
                return {
                  produitId: produit.id,
                  nbSachets: l.nbSachets,
                  nbFilets: l.nbFilets,
                  nbCartons: l.nbCartons,
                  prixSachet: l.prixSachet,
                  prixFilet: l.prixFilet,
                  prixCarton: l.prixCarton,
                  montant: l.montant ?? 0,
                  detail: l.detail,
                  ...forfaitDe(l),
                };
              }),
            },
          },
        });
      }

      // 6. Bon de commande numéroté (BCICHA 0000X), un par visite avec commande.
      let bonCommande: { numero: number } | null = null;
      const commandeLiee = commandeDeVente?.id ?? commande?.id ?? null;
      if (commandeLiee) {
        const bon = await tx.bonCommande.create({
          data: { commandeId: commandeLiee ?? undefined, venteId: commandeDeVente ? vente?.id : undefined },
          select: { numero: true },
        });
        bonCommande = bon;
      }

      // 7. Client indécis à relancer plus tard (idempotent par uuidClient).
      if (visite && input.indecis) {
        await tx.prospectIndecis.upsert({
          where: { uuidClient: input.indecis.uuidClient },
          update: {},
          create: {
            uuidClient: input.indecis.uuidClient,
            pointVenteId,
            commercialId: session.userId,
            visiteId: visite.id,
            cartonsEstimes: input.indecis.cartonsEstimes,
            note: input.indecis.note,
            dateRelance: new Date(input.indecis.dateRelance),
          },
        });
      }

      // 8. Échantillons donnés : sortie de stock sans facturation (jamais bloquant).
      if (input.echantillons?.length && !input.clientDivers) {
        const pv = await tx.pointVente.findUnique({ where: { id: pointVenteId }, select: { nom: true } });
        await enregistrerEchantillons(tx, {
          cle: input.uuidClient,
          lignes: input.echantillons,
          referenceId: visite?.id,
          note: `Échantillon · ${pv?.nom ?? "client"} · saisi par ${[session.prenom, session.nom].filter(Boolean).join(" ") || "commercial"}`,
        });
      }

      return { visite, vente, commande, bonCommande };
      },
      {
        // Délai généreux : l'écriture d'une photo en base64 (voir README —
        // limitation connue, en attendant un vrai stockage objet) plus la
        // latence réseau vers Supabase peuvent largement dépasser les 5s
        // par défaut de Prisma.
        timeout: 20000,
        maxWait: 10000,
      }
    );

    if (surcharges.length > 0 && input.pointVenteId) {
      const prods = await prisma.produit.findMany({ where: { id: { in: surcharges.map((x) => x.produitId) } }, select: { id: true, code: true } });
      const code = new Map(prods.map((p) => [p.id, p.code]));
      await journaliser({
        userId: session.userId,
        userNom: [session.prenom, session.nom].filter(Boolean).join(" ") || "—",
        role: session.role,
        action: "PRIX_VENTE_MODIFIE",
        libelle: "Prix modifié pour une vente",
        entiteType: "POINT_VENTE",
        entiteId: input.pointVenteId,
        resume: `${surcharges.map((x) => `${code.get(x.produitId) ?? "?"} : ${x.prixCarton} FCFA/carton`).join(" · ")}${input.prixVente?.garder ? " · gardé pour les prochaines commandes" : " · cette vente seulement"}`,
        details: input.prixVente,
        methode: "POST",
        chemin: "/api/visites",
      });
    }

    if (input.packReferencement || input.quartCarton) {
      await journaliser({
        userId: session.userId,
        userNom: [session.prenom, session.nom].filter(Boolean).join(" ") || "—",
        role: session.role,
        action: packHorsRegle ? "PACK_REFERENCEMENT_HORS_REGLE" : "FORFAIT_VENTE",
        libelle: packHorsRegle ? "Pack de référencement pris par un client qui avait déjà acheté" : "Pack / quart de carton vendu",
        entiteType: "POINT_VENTE",
        entiteId: input.pointVenteId ?? undefined,
        resume: [input.packReferencement ? "Pack de référencement" : null, input.quartCarton ? "Quart de carton" : null].filter(Boolean).join(" + "),
        methode: "POST",
        chemin: "/api/visites",
      });
    }

    return NextResponse.json(result, { status: 201 });
  } catch (error) {
    if (error instanceof InsufficientStockError) {
      return NextResponse.json({ error: error.message }, { status: 409 });
    }
    if (error instanceof DoublonEnvoi) {
      const vente = error.venteId ? await prisma.vente.findUnique({ where: { id: error.venteId }, include: { lignes: true } }) : null;
      const visite = error.visiteId ? await prisma.visite.findUnique({ where: { id: error.visiteId } }) : null;
      return NextResponse.json({ visite, vente, doublonEvite: true }, { status: 200 });
    }
    // Deux envois simultanés du même identifiant (ex. envoi lent + renvoi automatique) : le second perd la course
    // sur l'unicité ; on renvoie l'enregistrement du premier au lieu d'une erreur.
    if ((error as { code?: string } | null)?.code === "P2002") {
      try {
        if (uuidEnvoi) {
          // Le premier envoi finit peut-être sa transaction : on patiente quelques secondes avant de conclure.
          for (let essai = 0; essai < 10; essai++) {
            const visite = await prisma.visite.findUnique({ where: { uuidClient: uuidEnvoi }, include: { ventes: { include: { lignes: true, paiements: true } } } });
            if (visite) return NextResponse.json(visite, { status: 200 });
            await new Promise((r) => setTimeout(r, 400));
          }
        }
      } catch {
        /* retombe sur l'erreur normale */
      }
    }
    return handleApiError(error);
  }
}
