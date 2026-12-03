import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireModule } from "@/lib/auth/rbac";
import { handleApiError } from "@/lib/api-errors";
import { applyStockMovement, InsufficientStockError } from "@/lib/services/stock";
import { convertToSachets } from "@/lib/services/produits";
import { rafraichirAlerteLivraison } from "@/lib/jobs/alertes";
import { calculerLignesCommande, ErreurCalcul } from "@/lib/services/commande-calcul";
import { chargerPrixClient } from "@/lib/services/prix-client";
import { appliquerSurcharges, type SurchargeVente } from "@/lib/utils/tarifs";
import { avecJournal } from "@/lib/services/journal";

export const runtime = "nodejs";

const schema = z.object({
  statut: z.enum(["EN_ATTENTE", "EN_LIVRAISON", "LIVREE", "ANNULEE"]).optional(),
  // Date de livraison ajustée par l'admin (AAAA-MM-JJ) ; null pour l'effacer.
  dateLivraisonPrevue: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
}).refine((d) => d.statut !== undefined || d.dateLivraisonPrevue !== undefined, { message: "Rien à modifier." });

async function PATCH_(
  req: NextRequest,
  { params }: { params: { id: string } }
) {
  try {
    // Seul un admin change le statut d'une commande — décision de gestion,
    // pas une action terrain du commercial.
    await requireModule("commandes");

    const json = await req.json().catch(() => null);
    const parsed = schema.safeParse(json);
    if (!parsed.success) {
      return NextResponse.json({ error: "Données invalides." }, { status: 400 });
    }

    const existante = await prisma.commande.findUnique({
      where: { id: params.id },
      select: {
        id: true,
        statut: true,
        valideeAt: true,
        antidatee: true,
        dateCommande: true,
        pointVenteId: true,
        dateLivraisonPrevue: true,
        commercialId: true,
        pointVente: {
          select: {
            nom: true,
            vendeur: true,
            quartier: { select: { nom: true } },
            ville: { select: { nom: true } },
          },
        },
      },
    });

    if (!existante) {
      return NextResponse.json({ error: "Commande introuvable." }, { status: 404 });
    }

    const nouvelleDate =
      parsed.data.dateLivraisonPrevue === undefined
        ? undefined
        : parsed.data.dateLivraisonPrevue === null
          ? null
          : new Date(`${parsed.data.dateLivraisonPrevue}T12:00:00`);
    const dateChangee =
      nouvelleDate !== undefined &&
      (nouvelleDate?.toDateString() ?? null) !== (existante.dateLivraisonPrevue?.toDateString() ?? null);

    // Ajustement de la date seule (sans changer le statut).
    if (parsed.data.statut === undefined) {
      if (existante.statut === "ANNULEE" || existante.statut === "LIVREE") {
        return NextResponse.json({ error: "La date d'une commande livrée ou annulée ne se modifie plus." }, { status: 409 });
      }
      const maj = await prisma.commande.update({
        where: { id: params.id },
        data: { dateLivraisonPrevue: nouvelleDate },
        select: { id: true, statut: true },
      });
      if (dateChangee) await rafraichirAlerteLivraison(params.id);
      return NextResponse.json(maj);
    }
    const statutCible = parsed.data.statut;

    // Une commande déjà (en partie) encaissée ne peut pas être annulée ni repasser en attente :
    // l'argent resterait en caisse sans commande. Il faut passer par une facture d'avoir.
    if (statutCible === "ANNULEE" || statutCible === "EN_ATTENTE") {
      const [nbPaiements, nbAvoirs, nbRetours] = await Promise.all([
        prisma.paiement.count({ where: { commandeId: params.id } }),
        prisma.factureAvoir.count({ where: { commandeId: params.id } }),
        prisma.factureRetour.count({ where: { commandeId: params.id } }),
      ]);
      if (nbPaiements + nbAvoirs + nbRetours > 0) {
        return NextResponse.json(
          { error: "Cette commande a déjà des paiements, avoirs ou retours : elle ne peut plus être annulée. Établissez une facture d'avoir pour la corriger." },
          { status: 409 }
        );
      }
    }

    // Le stock n'est débité que lorsque l'admin clique sur « Livrée » (la marchandise
    // reste disponible tant qu'elle n'est pas partie) ; il est remis en stock si la
    // commande est annulée ou réactivée. On compare ce
    // qui est déjà sorti (mouvements de cette commande) à ce qui doit l'être :
    // l'opération est donc idempotente et ne débite jamais deux fois.
    const doitEtreSortie = statutCible === "LIVREE";
    const doitEtreValidee = ["EN_LIVRAISON", "LIVREE"].includes(statutCible);

    let commande;
    try {
      commande = await prisma.$transaction(async (tx) => {
        const lignes = await tx.commandeLigne.findMany({
          where: { commandeId: params.id },
          select: {
            produitId: true,
            nbSachets: true,
            nbFilets: true,
            nbCartons: true,
            produit: { select: { sachetsParFilet: true, sachetsParCarton: true } },
          },
        });

        const voulu = new Map<string, number>();
        if (doitEtreSortie) {
          for (const l of lignes) {
            voulu.set(l.produitId, (voulu.get(l.produitId) ?? 0) + convertToSachets(l.produit, l));
          }
        }

        const mouvements = await tx.mouvementStock.findMany({
          where: { referenceType: "COMMANDE", referenceId: params.id },
          select: { produitId: true, type: true, quantiteSachets: true },
        });
        const sorti = new Map<string, number>();
        for (const m of mouvements) {
          const signe = m.type === "SORTIE" ? 1 : -1;
          sorti.set(m.produitId, (sorti.get(m.produitId) ?? 0) + signe * m.quantiteSachets);
        }

        const produitIds = new Set([...voulu.keys(), ...sorti.keys()]);
        for (const produitId of produitIds) {
          const ecart = (voulu.get(produitId) ?? 0) - (sorti.get(produitId) ?? 0);
          if (ecart === 0) continue;
          await applyStockMovement(tx, {
            uuidClient: `cmd-${params.id}-${produitId}-${Date.now()}`,
            produitId,
            type: ecart > 0 ? "SORTIE" : "ENTREE",
            quantiteSachets: Math.abs(ecart),
            referenceType: "COMMANDE",
            referenceId: params.id,
            note: ecart > 0 ? "Livraison de commande" : "Annulation / réactivation de commande",
          });
        }

        return tx.commande.update({
          where: { id: params.id },
          data: {
            statut: statutCible,
            ...(nouvelleDate !== undefined ? { dateLivraisonPrevue: nouvelleDate } : {}),
            // Date de la 1re validation ; effacée si la commande redevient « en attente » ou est annulée.
            valideeAt: doitEtreValidee ? (existante.valideeAt ?? (existante.antidatee ? existante.dateCommande : new Date())) : null,
          },
          select: { id: true, statut: true },
        });
      });
    } catch (e) {
      if (e instanceof InsufficientStockError) {
        return NextResponse.json(
          { error: "Stock insuffisant pour livrer cette commande. Réapprovisionnez le stock puis réessayez." },
          { status: 409 }
        );
      }
      throw e;
    }

    // Quand l'admin valide une commande (passage en livraison), le
    // commercial qui l'a enregistrée est notifié — il n'a autrement aucun
    // moyen de savoir que sa commande a été traitée avant qu'elle arrive.
    if (dateChangee || statutCible === "EN_LIVRAISON" || statutCible === "ANNULEE" || statutCible === "LIVREE") {
      await rafraichirAlerteLivraison(params.id);
    }

    // Attribution automatique du code client désactivée pour l'instant (fusion des doublons d'abord).

    if (statutCible === "EN_LIVRAISON" && existante.statut !== "EN_LIVRAISON") {
      const nomVendeur = existante.pointVente.vendeur || existante.pointVente.nom;
      const quartier = existante.pointVente.quartier?.nom || existante.pointVente.ville?.nom || "";
      const message = quartier
        ? `Commande de ${nomVendeur} (${quartier}) : en cours de livraison.`
        : `Commande de ${nomVendeur} : en cours de livraison.`;

      await prisma.notification.create({
        data: { userId: existante.commercialId, message },
      });
    }

    return NextResponse.json(commande);
  } catch (error) {
    return handleApiError(error);
  }
}


const QTE = z.number().int().min(0).max(100_000).default(0);
const QTE_CARTONS = z.number().min(0).max(100_000).multipleOf(0.5).default(0);
const schemaModif = z.object({
  lignes: z.array(z.object({ produitCode: z.string(), nbSachets: QTE, nbFilets: QTE, nbCartons: QTE_CARTONS, detail: z.boolean().optional() })).min(1),
  modePaiement: z.enum(["ESPECES", "MOBILE_MONEY", "CREDIT_PARTIEL", "CREDIT_TOTAL"]).nullable().optional(),
  dateLivraisonPrevue: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  commercialId: z.string().uuid().optional(),
});

/**
 * Modification d'une commande par l'admin (quantités, mode de paiement, date de livraison, commercial).
 * Possible tant que la commande n'est pas livrée ni annulée et qu'aucun paiement, avoir ou retour n'existe :
 * ensuite, la correction passe par une facture d'avoir. Les prix sont recalculés côté serveur.
 */
async function PUT_(req: NextRequest, { params }: { params: { id: string } }) {
  try {
    await requireModule("commandes");
    const parsed = schemaModif.safeParse(await req.json().catch(() => null));
    if (!parsed.success) {
      return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Données invalides." }, { status: 400 });
    }
    const d = parsed.data;

    const existante = await prisma.commande.findUnique({
      where: { id: params.id },
      select: { id: true, statut: true, venteId: true, pointVenteId: true, pointVente: { select: { typeId: true } } },
    });
    if (!existante) return NextResponse.json({ error: "Commande introuvable." }, { status: 404 });
    if (existante.statut === "LIVREE" || existante.statut === "ANNULEE") {
      return NextResponse.json(
        { error: "Une commande livrée ou annulée ne se modifie plus : établissez une facture d'avoir ou de retour." },
        { status: 409 }
      );
    }
    const [nbPaiements, nbAvoirs, nbRetours] = await Promise.all([
      prisma.paiement.count({ where: { commandeId: params.id } }),
      prisma.factureAvoir.count({ where: { commandeId: params.id } }),
      prisma.factureRetour.count({ where: { commandeId: params.id } }),
    ]);
    if (nbPaiements + nbAvoirs + nbRetours > 0) {
      return NextResponse.json({ error: "Cette commande a déjà des paiements, avoirs ou retours : elle ne peut plus être modifiée." }, { status: 409 });
    }

    const [produits, prixParType, paliers] = await Promise.all([
      prisma.produit.findMany({ where: { actif: true } }),
      prisma.prixParType.findMany(),
      prisma.palierPrix.findMany(),
    ]);
    const negocie = await chargerPrixClient(prisma, existante.pointVenteId);
    // Prix fixé à la vente (superviseur / admin) : une modification de quantités ne doit pas le faire revenir au tarif du
    // catalogue. On le repère en recalculant la commande telle qu'elle était : si le prix enregistré diffère du tarif,
    // c'est qu'il a été choisi à la main, et on le garde pour ce produit.
    const refCalcul = { produits, prixParType, paliers, typeId: existante.pointVente.typeId };
    const anciennes = await prisma.commandeLigne.findMany({
      where: { commandeId: params.id, detail: false, forfait: null },
      select: { produitId: true, nbSachets: true, nbFilets: true, nbCartons: true, prixCarton: true },
    });
    const codeParId = new Map(produits.map((p) => [p.id, p.code]));
    const fixes: SurchargeVente[] = [];
    try {
      const refaites = calculerLignesCommande(
        anciennes.filter((l) => codeParId.has(l.produitId)).map((l) => ({ produitCode: codeParId.get(l.produitId)!, nbSachets: l.nbSachets, nbFilets: l.nbFilets, nbCartons: Number(l.nbCartons) })),
        { ...refCalcul, ...negocie }
      );
      for (const a of anciennes) {
        const r = refaites.find((x) => x.produitId === a.produitId && !x.detail);
        if (r && Math.abs(Number(a.prixCarton) - r.prixCarton) > 0.5 && !fixes.some((f) => f.produitId === a.produitId)) fixes.push({ produitId: a.produitId, prixCarton: Number(a.prixCarton) });
      }
    } catch {
      /* ancien produit inconnu : on retombe sur le calcul normal */
    }
    const negocieEffectif = fixes.length
      ? appliquerSurcharges(
          { prixClient: negocie.prixClient.map((x) => ({ produitId: x.produitId, prixCarton: Number(x.prixCarton) })), paliersClient: negocie.paliersClient.map((x) => ({ produitId: x.produitId, minCartons: x.minCartons, maxCartons: x.maxCartons, prixCarton: Number(x.prixCarton) })) },
          fixes
        )
      : negocie;
    const lignes = calculerLignesCommande(d.lignes, { ...refCalcul, ...negocieEffectif });
    // Forfaits (pack de référencement, quart de carton) : conservés tels quels, jamais recalculés au tarif.
    const forfaitsExistants = await prisma.commandeLigne.count({ where: { commandeId: params.id, forfait: { not: null } } });
    if (lignes.length === 0 && forfaitsExistants === 0) return NextResponse.json({ error: "Indiquez au moins une quantité." }, { status: 400 });

    // Ventes au détail déjà enregistrées à un autre prix (tarif personnel du bureau) : on garde ce prix,
    // jamais celui du catalogue. Prix mélangés sur un même produit : seules des quantités inchangées sont acceptées.
    const anciennesDetail = await prisma.commandeLigne.findMany({
      where: { commandeId: params.id, detail: true },
      select: { produitId: true, nbSachets: true, nbFilets: true, prixSachet: true, prixFilet: true, montant: true },
    });
    const lignesFinales: typeof lignes = [];
    for (const l of lignes) {
      const anc = l.detail ? anciennesDetail.filter((x) => x.produitId === l.produitId) : [];
      if (anc.length === 0) {
        lignesFinales.push(l);
        continue;
      }
      const prix = new Set(anc.map((x) => `${Number(x.prixSachet)}|${Number(x.prixFilet)}`));
      if (prix.size === 1) {
        const ps = Number(anc[0].prixSachet);
        const pf = Number(anc[0].prixFilet);
        lignesFinales.push({ ...l, prixSachet: ps, prixFilet: pf, montant: l.nbSachets * ps + l.nbFilets * pf });
      } else if (anc.reduce((t, x) => t + x.nbSachets, 0) === l.nbSachets && anc.reduce((t, x) => t + x.nbFilets, 0) === l.nbFilets) {
        for (const x of anc) lignesFinales.push({ ...l, nbSachets: x.nbSachets, nbFilets: x.nbFilets, prixSachet: Number(x.prixSachet), prixFilet: Number(x.prixFilet), montant: Number(x.montant) });
      } else {
        return NextResponse.json({ error: "Cette facture mélange des ventes à des prix différents (tarif bureau) : modifier les quantités du détail n'est pas possible ici." }, { status: 409 });
      }
    }
    const montantForfaits = Number((await prisma.commandeLigne.aggregate({ where: { commandeId: params.id, forfait: { not: null } }, _sum: { montant: true } }))._sum.montant ?? 0);
    const total = lignesFinales.reduce((t, l) => t + l.montant, 0) + montantForfaits;

    const maj = await prisma.$transaction(async (tx) => {
      await tx.commandeLigne.deleteMany({ where: { commandeId: params.id, forfait: null } });
      const c = await tx.commande.update({
        where: { id: params.id },
        data: {
          montantTotal: total,
          ...(d.modePaiement !== undefined ? { modePaiement: d.modePaiement } : {}),
          ...(d.commercialId ? { commercialId: d.commercialId } : {}),
          ...(d.dateLivraisonPrevue !== undefined
            ? { dateLivraisonPrevue: d.dateLivraisonPrevue ? new Date(`${d.dateLivraisonPrevue}T12:00:00`) : null }
            : {}),
          lignes: { create: lignesFinales },
        },
        select: { id: true, montantTotal: true },
      });
      // Les statistiques du commercial (vente d'origine) suivent la commande corrigée ; ses lignes au détail sont conservées.
      if (existante.venteId) {
        await tx.venteLigne.deleteMany({ where: { venteId: existante.venteId, detail: false, forfait: null } });
        await tx.venteLigne.createMany({ data: lignes.filter((l) => !l.detail).map((l) => ({ ...l, venteId: existante.venteId! })) });
        const t = await tx.venteLigne.aggregate({ where: { venteId: existante.venteId }, _sum: { montant: true } });
        await tx.vente.update({ where: { id: existante.venteId }, data: { montantTotal: t._sum.montant ?? 0 } });
      }
      return c;
    });
    await rafraichirAlerteLivraison(params.id);
    return NextResponse.json({ id: maj.id, montantTotal: Number(maj.montantTotal) });
  } catch (error) {
    if (error instanceof ErreurCalcul) return NextResponse.json({ error: error.message }, { status: error.statut });
    return handleApiError(error);
  }
}

export const PATCH = avecJournal(PATCH_);
export const PUT = avecJournal(PUT_);
