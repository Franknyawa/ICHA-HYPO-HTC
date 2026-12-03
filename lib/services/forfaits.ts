import type { Prisma, PrismaClient } from "@prisma/client";
import { lignesForfaits, type LigneForfait, type ProduitForfait } from "@/lib/utils/forfaits";

type Db = PrismaClient | Prisma.TransactionClient;

export function versProduitForfait(p: { id: string; code: string; prixSachet: unknown; prixFilet: unknown; prixCarton: unknown; sachetsParCarton: number; sachetsParFilet: number | null }): ProduitForfait {
  return {
    id: p.id,
    code: p.code,
    prixSachet: Number(p.prixSachet),
    prixFilet: p.prixFilet == null ? null : Number(p.prixFilet),
    prixCarton: Number(p.prixCarton),
    sachetsParCarton: p.sachetsParCarton,
    sachetsParFilet: p.sachetsParFilet,
  };
}

/**
 * Le pack de référencement n'est proposé qu'à un client qui n'a encore rien acheté : aucune commande
 * (hors annulées) et aucune vente qui ne soit pas rattachée à une commande. Un client dont la première
 * commande est annulée y a de nouveau droit.
 */
export async function packDisponible(db: Db, pointVenteId: string): Promise<boolean> {
  const commandes = await db.commande.count({ where: { pointVenteId, statut: { not: "ANNULEE" } } });
  if (commandes > 0) return false;
  const ventes = await db.vente.findMany({ where: { pointVenteId }, select: { id: true } });
  if (ventes.length === 0) return true;
  const liees = await db.commande.findMany({ where: { venteId: { in: ventes.map((v) => v.id) } }, select: { venteId: true } });
  const idsLiees = new Set(liees.map((c) => c.venteId));
  return ventes.every((v) => idsLiees.has(v.id));
}

/** Ensemble des clients qui ont déjà acheté (pour la liste hors ligne). */
export async function clientsAyantAchete(db: Db): Promise<Set<string>> {
  const rows = await db.commande.findMany({ where: { statut: { not: "ANNULEE" } }, distinct: ["pointVenteId"], select: { pointVenteId: true } });
  return new Set(rows.map((r) => r.pointVenteId));
}

export async function construireForfaits(db: Db, opts: { pack?: boolean; quart?: boolean }): Promise<LigneForfait[]> {
  if (!opts.pack && !opts.quart) return [];
  const produits = await db.produit.findMany({ where: { code: { in: ["HYPO", "HTC"] } } });
  return lignesForfaits(produits.map(versProduitForfait), opts);
}
