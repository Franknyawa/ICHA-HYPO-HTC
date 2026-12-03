import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireModule } from "@/lib/auth/rbac";
import { handleApiError } from "@/lib/api-errors";
import { listCommandes } from "@/lib/queries/commandes";
import { texteLieu } from "@/lib/services/lieu-divers";
import { ajouterVentesDetail, obtenirClientDivers } from "@/lib/services/client-divers";
import { jourDouala, debutJour } from "@/lib/utils/periode";
import { getRemiseBureauPct } from "@/lib/services/remise-bureau";
import { calculerLignesCommande, ErreurCalcul } from "@/lib/services/commande-calcul";
import { enregistrerEchantillons } from "@/lib/services/echantillons";
import { echantillonsSchema } from "@/lib/validations/visite";
import { chargerPrixClientAvecSurcharges, enregistrerPrixClient, memoriserSurcharges, prixClientSchema, surchargesValides, verifierPrixClient } from "@/lib/services/prix-client";
import { prixVenteSchema } from "@/lib/validations/prix-vente";
import { avecJournal, journaliser } from "@/lib/services/journal";
import { construireForfaits, packDisponible } from "@/lib/services/forfaits";

export const runtime = "nodejs";

export async function GET(req: NextRequest) {
  try {
    await requireModule("commandes");

    const sp = req.nextUrl.searchParams;
    const result = await listCommandes({
      page: sp.get("page") ? Number(sp.get("page")) : undefined,
      pageSize: sp.get("pageSize") ? Number(sp.get("pageSize")) : undefined,
      statut:
        (sp.get("statut") as "EN_ATTENTE" | "EN_LIVRAISON" | "LIVREE" | "ANNULEE" | null) ??
        undefined,
      villeId: sp.get("villeId") ?? undefined,
      commercialId: sp.get("commercialId") ?? undefined,
      dateFrom: sp.get("dateFrom") ?? undefined,
      dateTo: sp.get("dateTo") ?? undefined,
    });

    return NextResponse.json(result);
  } catch (error) {
    return handleApiError(error);
  }
}

const QTE = z.number().int().min(0).max(100_000).default(0);
// Cartons : les demi-cartons (0,5 / 1,5…) sont acceptés.
const QTE_CARTONS = z.number().min(0).max(100_000).multipleOf(0.5).default(0);

const schema = z
  .object({
    pointVenteId: z.string().uuid().optional(),
    nouveauPointVente: z
      .object({
        nom: z.string().trim().min(2).max(160),
        vendeur: z.string().trim().max(160).optional(),
        telephoneVendeur: z.string().trim().max(40).optional(),
        villeId: z.string().uuid(),
        quartierNom: z.string().trim().max(120).optional(),
        repere: z.string().trim().max(300).optional(),
        typeId: z.string().uuid().optional().nullable(),
        latitude: z.number().min(-90).max(90).optional(),
        longitude: z.number().min(-180).max(180).optional(),
        precisionGps: z.number().min(0).max(99999).optional(),
      })
      .optional(),
    /** Prix négociés du NOUVEAU client, fixés dès son recensement : valables dès cette première commande. */
    prixNegocies: prixClientSchema.optional(),
    /** Prix du carton modifié pour CETTE vente (client existant) ; `garder` = aussi pour les suivantes. */
    prixVente: prixVenteSchema.optional(),
    /** Pack de référencement (2 400 FCFA, une seule fois par client) et quart de carton HYPO + HTC (un seul) : lignes construites ici. */
    packReferencement: z.boolean().optional(),
    quartCarton: z.boolean().optional(),
    /** Achat par un « client divers » : aucun client créé. */
    clientDivers: z.boolean().optional(),
    lieuDivers: z.object({ villeId: z.string().uuid(), quartierNom: z.string().trim().max(120).optional() }).optional(),
    commercialId: z.string().uuid().optional(),
    lignes: z.array(z.object({ produitCode: z.string(), nbSachets: QTE, nbFilets: QTE, nbCartons: QTE_CARTONS, detail: z.boolean().optional() })),
    modePaiement: z.enum(["ESPECES", "MOBILE_MONEY", "CREDIT_PARTIEL", "CREDIT_TOTAL"]).optional(),
    dateLivraisonPrevue: z.string().datetime().optional(),
    /** Commande antidatée (AAAA-MM-JJ) — admin / super admin uniquement. */
    dateCommande: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    /** Tarif du personnel du bureau (remise sur la vente au détail). */
    tarifBureau: z.boolean().optional(),
    /** Échantillons donnés (sachets) : sortent du stock sans être facturés. */
    echantillons: echantillonsSchema.optional(),
    /** Position GPS de la boutique saisie pour un nouveau client. */
  })
  // Une vente uniquement au détail va sur le « client divers » : aucun point de vente à choisir.
  .refine((d) => d.pointVenteId || d.nouveauPointVente || d.clientDivers || d.lignes.every((l) => l.detail), { message: "Choisissez ou créez un point de vente." });

/**
 * Commande saisie au bureau. Même traitement que sur le terrain : prix figés
 * (base → type de boutique → grille), commande « en attente », créance à
 * encaisser. Un nouveau client entre dans la liste des points de vente.
 * Les prix sont TOUJOURS recalculés ici, jamais repris du navigateur.
 */
async function POST_(req: NextRequest) {
  try {
    const session = await requireModule("commandes");
    const parsed = schema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) {
      return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Données invalides." }, { status: 400 });
    }
    const d = parsed.data;

    // Antidater : réservé à l'admin et au super admin ; jamais dans le futur.
    let dateCmd: Date | undefined;
    let antidatee = false;
    if (d.dateCommande) {
      if (session.role !== "ADMIN" && session.role !== "SUPER_ADMIN") {
        return NextResponse.json({ error: "Seuls l'admin et le super admin peuvent antidater une commande." }, { status: 403 });
      }
      if (Number.isNaN(debutJour(d.dateCommande).getTime())) return NextResponse.json({ error: "Date invalide." }, { status: 400 });
      if (d.dateCommande > jourDouala()) return NextResponse.json({ error: "La date de la commande ne peut pas être dans le futur." }, { status: 400 });
      if (d.dateCommande < jourDouala()) {
        antidatee = true;
        dateCmd = new Date(`${d.dateCommande}T12:00:00+01:00`); // midi à Douala : reste dans le bon jour
      }
    }
    const tarifBureau = !!d.tarifBureau && (session.role === "ADMIN" || session.role === "SUPER_ADMIN");
    const remiseBureauPct = tarifBureau ? await getRemiseBureauPct() : 0;

    const surcharges = d.prixVente?.surcharges ?? [];
    if (surcharges.length > 0) {
      if (!d.pointVenteId) return NextResponse.json({ error: "Le prix ne se modifie que pour un client existant." }, { status: 400 });
      if (!surchargesValides(surcharges)) return NextResponse.json({ error: "Un produit ne peut avoir qu'un seul prix." }, { status: 400 });
      if ((await prisma.produit.count({ where: { id: { in: surcharges.map((x) => x.produitId) } } })) !== surcharges.length) {
        return NextResponse.json({ error: "Produit inconnu." }, { status: 400 });
      }
    }
    if (d.prixNegocies) {
      if (!d.nouveauPointVente) return NextResponse.json({ error: "Les prix négociés se fixent à la création du client ; pour un client existant, utilisez sa fiche." }, { status: 400 });
      const erreurPrix = verifierPrixClient(d.prixNegocies);
      if (erreurPrix) return NextResponse.json({ error: erreurPrix }, { status: 400 });
      const ids = d.prixNegocies.produits.map((p) => p.produitId);
      if (new Set(ids).size !== ids.length || (await prisma.produit.count({ where: { id: { in: ids } } })) !== ids.length) {
        return NextResponse.json({ error: "Produit inconnu ou en double dans les prix négociés." }, { status: 400 });
      }
    }

    const lignesUtiles = d.lignes.filter((l) => l.nbSachets + l.nbFilets + l.nbCartons > 0);
    const veutForfait = !!d.packReferencement || !!d.quartCarton;
    if (lignesUtiles.length === 0 && !veutForfait) return NextResponse.json({ error: "Indiquez au moins une quantité." }, { status: 400 });

    const [produits, prixParType, paliers] = await Promise.all([
      prisma.produit.findMany({ where: { actif: true } }),
      prisma.prixParType.findMany(),
      prisma.palierPrix.findMany(),
    ]);

    const commande = await prisma.$transaction(async (tx) => {
      let pointVenteId = d.pointVenteId;
      let typeId: string | null = null;

      if (pointVenteId) {
        const pv = await tx.pointVente.findUnique({ where: { id: pointVenteId }, select: { typeId: true } });
        if (!pv) throw new ErreurMetier("Point de vente introuvable.", 404);
        typeId = pv.typeId;
      } else if (d.clientDivers) {
        pointVenteId = await obtenirClientDivers(tx, session.userId);
      } else if (d.nouveauPointVente) {
        const n = d.nouveauPointVente;
        const doublon = await tx.pointVente.findFirst({
          where: { villeId: n.villeId, nom: { equals: n.nom, mode: "insensitive" }, archivedAt: null },
          select: { id: true },
        });
        if (doublon) {
          throw new ErreurMetier("Ce point de vente existe déjà dans cette ville : sélectionnez-le dans la recherche.", 409);
        }
        let quartierId: string | undefined;
        const quartierNom = n.quartierNom?.replace(/\s+/g, " ").trim();
        if (quartierNom) {
          const existant = await tx.quartier.findFirst({
            where: { villeId: n.villeId, nom: { equals: quartierNom, mode: "insensitive" } },
            select: { id: true },
          });
          quartierId = existant ? existant.id : (await tx.quartier.create({ data: { nom: quartierNom, villeId: n.villeId } })).id;
        }
        const cree = await tx.pointVente.create({
          data: {
            nom: n.nom,
            vendeur: n.vendeur || undefined,
            telephoneVendeur: n.telephoneVendeur || undefined,
            villeId: n.villeId,
            quartierId,
            repere: n.repere || undefined,
            typeId: n.typeId ?? undefined,
            typesIds: n.typeId ? [n.typeId] : [],
            ...(n.latitude != null && n.longitude != null
              ? { latitude: n.latitude, longitude: n.longitude, precisionGps: n.precisionGps != null ? Math.min(9999.99, n.precisionGps) : undefined }
              : {}),
            createdById: session.userId,
          },
        });
        pointVenteId = cree.id;
        typeId = n.typeId ?? null;
        // Prix négociés enregistrés AVANT le calcul : la toute première commande les applique déjà.
        if (d.prixNegocies) await enregistrerPrixClient(tx, cree.id, d.prixNegocies, session.userId);
      }
      if (!pointVenteId && !lignesUtiles.every((l) => l.detail)) throw new ErreurMetier("Point de vente manquant.", 400);

      // Prix négociés avec ce client (grossiste), s'il en a : prioritaires sur le type de boutique.
      const negocie = await chargerPrixClientAvecSurcharges(tx, pointVenteId, surcharges);
      if (d.prixVente?.garder && surcharges.length > 0 && pointVenteId) await memoriserSurcharges(tx, pointVenteId, surcharges, session.userId);
      const toutes = calculerLignesCommande(lignesUtiles, { produits, prixParType, paliers, typeId, remiseBureauPct, ...negocie });
      // Vente au détail : portée par la facture unique « CLIENT DIVERS » du jour, pas par ce client.
      const lignesDivers = toutes.filter((l) => l.detail);
      const lignes = toutes.filter((l) => !l.detail);

      // Forfaits : pack (une fois par client, hors client divers) et quart de carton, calculés ici.
      const forfaits = (await construireForfaits(tx, { pack: d.packReferencement, quart: d.quartCarton })).map(({ produitCode: _c, ...l }) => l);
      if (d.packReferencement && pointVenteId && !d.clientDivers && !(await packDisponible(tx, pointVenteId))) {
        throw new ErreurMetier("Ce client a déjà acheté : le pack de référencement n'est plus disponible.", 409);
      }
      const lignesClient = [...lignes, ...forfaits];
      const role = session.role === "SUPERVISEUR" ? "Superviseur" : "Admin";
      const saisiePar = `${role} · ${[session.prenom, session.nom].filter(Boolean).join(" ") || "bureau"}`;
      const sourceDetail = tarifBureau ? `Personnel bureau (−${remiseBureauPct} %) · ${saisiePar}` : saisiePar;
      const idDivers = lignesDivers.length
        ? await ajouterVentesDetail(tx, {
            lignes: lignesDivers,
            commercialId: d.commercialId ?? session.userId,
            userId: session.userId,
            date: dateCmd ?? new Date(),
            antidatee,
            origine: { source: sourceDetail, lieu: d.clientDivers ? await texteLieu(tx, d.lieuDivers) : null },
          })
        : null;
      const noterEchantillons = async (pvId: string | null, refId: string) => {
        if (!d.echantillons?.length) return;
        const pv = pvId ? await tx.pointVente.findUnique({ where: { id: pvId }, select: { nom: true } }) : null;
        await enregistrerEchantillons(tx, {
          cle: crypto.randomUUID(),
          lignes: d.echantillons,
          referenceId: refId,
          note: `Échantillon · ${pv?.nom ?? "client"} · saisi par ${saisiePar}`,
        });
      };
      if (lignesClient.length === 0) {
        const c = await tx.commande.findUniqueOrThrow({ where: { id: idDivers! }, select: { id: true, montantTotal: true } });
        await noterEchantillons(pointVenteId ?? null, c.id);
        return c;
      }
      const creee = await tx.commande.create({
        data: {
          uuidClient: crypto.randomUUID(),
          saisiePar,
          pointVenteId: pointVenteId!,
          commercialId: d.commercialId ?? session.userId,
          ...(dateCmd ? { dateCommande: dateCmd, antidatee: true } : {}),
          dateLivraisonPrevue: d.dateLivraisonPrevue ? new Date(d.dateLivraisonPrevue) : dateCmd,
          montantTotal: lignesClient.reduce((t, l) => t + l.montant, 0),
          modePaiement: d.modePaiement,
          lignes: { create: lignesClient },
        },
        select: { id: true, montantTotal: true },
      });
      await noterEchantillons(pointVenteId!, creee.id);
      return creee;
    });

    if (surcharges.length > 0 && d.pointVenteId) {
      const prods = await prisma.produit.findMany({ where: { id: { in: surcharges.map((x) => x.produitId) } }, select: { id: true, code: true } });
      const code = new Map(prods.map((p) => [p.id, p.code]));
      await journaliser({
        userId: session.userId,
        userNom: [session.prenom, session.nom].filter(Boolean).join(" ") || "—",
        role: session.role,
        action: "PRIX_VENTE_MODIFIE",
        libelle: "Prix modifié pour une vente",
        entiteType: "POINT_VENTE",
        entiteId: d.pointVenteId,
        resume: `${surcharges.map((x) => `${code.get(x.produitId) ?? "?"} : ${x.prixCarton} FCFA/carton`).join(" · ")}${d.prixVente?.garder ? " · gardé pour les prochaines commandes" : " · cette vente seulement"}`,
        details: d.prixVente,
        methode: "POST",
        chemin: "/api/commandes",
      });
    }

    return NextResponse.json({ id: commande.id, montantTotal: Number(commande.montantTotal) }, { status: 201 });
  } catch (error) {
    if (error instanceof ErreurCalcul) return NextResponse.json({ error: error.message }, { status: error.statut });
    if (error instanceof ErreurMetier) return NextResponse.json({ error: error.message }, { status: error.statut });
    return handleApiError(error);
  }
}

class ErreurMetier extends Error {
  constructor(message: string, public statut: number) {
    super(message);
  }
}

export const POST = avecJournal(POST_);
