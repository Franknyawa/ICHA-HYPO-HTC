"use client";

import { Gift, PieChart } from "lucide-react";
import { lignesPack, lignesQuart, PACK_PRIX, totalForfaits, type ProduitForfait } from "@/lib/utils/forfaits";
import type { ProduitForm } from "@/lib/utils/commande-terrain";
import type { LigneSource } from "@/lib/utils/documents";

const fcfa = (n: number) => `${Math.round(n).toLocaleString("fr-FR")} FCFA`;

export const versProduitsForfait = (produits: ProduitForm[]): ProduitForfait[] =>
  produits.map((p) => ({
    id: p.id,
    code: p.code,
    prixSachet: Number(p.prixSachet),
    prixFilet: p.prixFilet === null || p.prixFilet === undefined ? null : Number(p.prixFilet),
    prixCarton: Number(p.prixCarton),
    sachetsParCarton: p.sachetsParCarton ?? 0,
    sachetsParFilet: p.sachetsParFilet ?? null,
  }));

/** Montant des forfaits cochés (aperçu : le serveur refait le calcul). */
export function montantForfaits(produits: ProduitForm[], pack: boolean, quart: boolean): number {
  const p = versProduitsForfait(produits);
  return (pack ? totalForfaits(lignesPack(p) ?? []) : 0) + (quart ? totalForfaits(lignesQuart(p) ?? []) : 0);
}

export function payloadForfaits(pack: boolean, quart: boolean) {
  return { ...(pack ? { packReferencement: true } : {}), ...(quart ? { quartCarton: true } : {}) };
}

/**
 * Deux options de vente : le pack de référencement (premier achat d'un client, une seule fois) et le quart de carton
 * (HYPO + HTC ensemble, un seul par vente, calculé sur le prix catalogue du carton).
 */
export function ForfaitsEditeur({
  produits,
  packDisponible,
  pack,
  onPack,
  quart,
  onQuart,
}: {
  produits: ProduitForm[];
  packDisponible: boolean;
  pack: boolean;
  onPack: (b: boolean) => void;
  quart: boolean;
  onQuart: (b: boolean) => void;
}) {
  const p = versProduitsForfait(produits);
  const lq = lignesQuart(p);
  const lp = lignesPack(p);
  if (!lq && !lp) return null;

  const ligne = "flex cursor-pointer items-start gap-3 rounded-xl border border-slate-200 px-4 py-3 dark:border-slate-700";
  const case_ = "mt-0.5 h-5 w-5 rounded border-slate-300 accent-[#359980]";

  return (
    <div className="space-y-2">
      {lp && packDisponible && (
        <label className={ligne}>
          <input type="checkbox" checked={pack} onChange={(e) => onPack(e.target.checked)} className={case_} />
          <span className="flex-1">
            <span className="flex items-center gap-1.5 text-sm font-semibold text-slate-900 dark:text-slate-100">
              <Gift size={15} className="text-[#359980]" /> Pack de référencement · {fcfa(PACK_PRIX)}
            </span>
            <span className="block text-xs text-slate-500 dark:text-slate-400">
              15 sachets HYPO + 15 sachets HTC, plus 3 HYPO et 1 HTC offerts. Une seule fois, pour un premier achat.
            </span>
          </span>
        </label>
      )}
      {lq && (
        <label className={ligne}>
          <input type="checkbox" checked={quart} onChange={(e) => onQuart(e.target.checked)} className={case_} />
          <span className="flex-1">
            <span className="flex items-center gap-1.5 text-sm font-semibold text-slate-900 dark:text-slate-100">
              <PieChart size={15} className="text-[#359980]" /> Quart de carton · {fcfa(totalForfaits(lq))}
            </span>
            <span className="block text-xs text-slate-500 dark:text-slate-400">
              1/4 de carton HYPO ({fcfa(lq[0].montant)}) + 1/4 de carton HTC ({fcfa(lq[1].montant)}). Les deux saveurs ensemble, un seul quart par vente.
            </span>
          </span>
        </label>
      )}
    </div>
  );
}

/** Lignes de forfait pour les documents imprimés (bon de commande) et l'aperçu. */
export function sourcesForfaits(produits: ProduitForm[], pack: boolean, quart: boolean): LigneSource[] {
  const p = versProduitsForfait(produits);
  const lignes = [...(pack ? lignesPack(p) ?? [] : []), ...(quart ? lignesQuart(p) ?? [] : [])];
  return lignes.map((l) => {
    const prod = produits.find((x) => x.id === l.produitId);
    return {
      produitCode: l.produitCode,
      produitNom: prod?.nom ?? l.produitCode,
      designation: prod?.designation ?? null,
      sachetsParCarton: prod?.sachetsParCarton ?? null,
      sachetsParFilet: prod?.sachetsParFilet ?? null,
      volumeMl: prod?.volumeMl ?? null,
      nbSachets: l.nbSachets,
      nbFilets: l.nbFilets,
      nbCartons: 0,
      prixSachet: l.prixSachet,
      prixFilet: l.prixFilet,
      prixCarton: l.prixCarton,
      montant: l.montant,
      forfait: l.forfait,
      bonusSachets: l.bonusSachets,
    };
  });
}
