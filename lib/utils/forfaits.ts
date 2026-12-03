// Forfaits de vente : pack de référencement (une fois par client) et quart de carton (HYPO + HTC).
// Calcul partagé par le serveur (qui a le dernier mot) et par les écrans (aperçu du total).
// Les lignes produites portent des prix unitaires COHÉRENTS avec leur montant : les outils de recalcul
// (règle « base carton », avoirs) retombent sur le même montant.

export const PACK_PRIX = 2400;
/** Sachets payés + offerts du pack, par produit. */
export const PACK_COMPOSITION = {
  HYPO: { payes: 15, bonus: 3 },
  HTC: { payes: 15, bonus: 1 },
} as const;
export const CODES_FORFAIT = ["HYPO", "HTC"] as const;

export type ProduitForfait = {
  id: string;
  code: string;
  prixSachet: number;
  prixFilet: number | null;
  prixCarton: number;
  sachetsParCarton: number;
  sachetsParFilet: number | null;
};

export type LigneForfait = {
  produitId: string;
  produitCode: string;
  nbSachets: number;
  nbFilets: number;
  nbCartons: number;
  prixSachet: number;
  prixFilet: number;
  prixCarton: number;
  montant: number;
  detail: false;
  forfait: "PACK" | "QUART";
  bonusSachets: number;
};

const arrondi2 = (n: number) => Math.round(n * 100) / 100;

function trouver(produits: ProduitForfait[]) {
  const hypo = produits.find((p) => p.code === "HYPO");
  const htc = produits.find((p) => p.code === "HTC");
  return hypo && htc ? { hypo, htc } : null;
}

/** Pack de référencement : 2 400 FCFA, réparti 1 200 / 1 200 sur HYPO et HTC. Null si un des produits manque. */
export function lignesPack(produits: ProduitForfait[]): LigneForfait[] | null {
  const t = trouver(produits);
  if (!t) return null;
  return [t.hypo, t.htc].map((p) => {
    const c = PACK_COMPOSITION[p.code as "HYPO" | "HTC"];
    const sachets = c.payes + c.bonus;
    const montant = PACK_PRIX / 2;
    const prixSachet = arrondi2(montant / sachets);
    return {
      produitId: p.id,
      produitCode: p.code,
      nbSachets: sachets,
      nbFilets: 0,
      nbCartons: 0,
      prixSachet,
      prixFilet: p.sachetsParFilet ? arrondi2(prixSachet * p.sachetsParFilet) : Number(p.prixFilet ?? 0),
      prixCarton: p.prixCarton,
      montant,
      detail: false as const,
      forfait: "PACK" as const,
      bonusSachets: c.bonus,
    };
  });
}

/**
 * Quart de carton : 1/4 de carton de HYPO ET de HTC (jamais une seule saveur), toujours calculé sur le prix
 * du carton du catalogue (9 000 / 9 600), jamais sur un prix négocié. Un seul quart par vente.
 */
export function lignesQuart(produits: ProduitForfait[]): LigneForfait[] | null {
  const t = trouver(produits);
  if (!t) return null;
  const lignes: LigneForfait[] = [];
  for (const p of [t.hypo, t.htc]) {
    if (p.sachetsParCarton % 4 !== 0) return null;
    const sachetsTotal = p.sachetsParCarton / 4;
    const montant = Math.round(p.prixCarton / 4);
    const spf = p.sachetsParFilet ?? 0;
    const enFilets = spf > 0 && sachetsTotal % spf === 0;
    const filets = enFilets ? sachetsTotal / spf : 0;
    const sachets = enFilets ? 0 : sachetsTotal;
    const prixFilet = enFilets ? arrondi2(montant / filets) : Number(p.prixFilet ?? 0);
    const prixSachet = enFilets ? arrondi2(prixFilet / spf) : arrondi2(montant / sachets);
    lignes.push({
      produitId: p.id,
      produitCode: p.code,
      nbSachets: sachets,
      nbFilets: filets,
      nbCartons: 0,
      prixSachet,
      prixFilet,
      prixCarton: p.prixCarton,
      montant,
      detail: false,
      forfait: "QUART",
      bonusSachets: 0,
    });
  }
  return lignes;
}

export function lignesForfaits(produits: ProduitForfait[], opts: { pack?: boolean; quart?: boolean }): LigneForfait[] {
  const out: LigneForfait[] = [];
  if (opts.pack) {
    const l = lignesPack(produits);
    if (!l) throw new Error("Pack de référencement indisponible : produits HYPO et HTC introuvables.");
    out.push(...l);
  }
  if (opts.quart) {
    const l = lignesQuart(produits);
    if (!l) throw new Error("Quart de carton indisponible : produits HYPO et HTC introuvables ou carton non divisible par 4.");
    out.push(...l);
  }
  return out;
}

export const totalForfaits = (l: { montant: number }[]) => l.reduce((t, x) => t + x.montant, 0);

/** Libellé court d'une ligne forfait (écrans, factures). */
export function libelleForfait(l: { forfait?: string | null; produitCode: string; nbSachets: number; nbFilets: number; bonusSachets?: number }) {
  if (l.forfait === "PACK") {
    const payes = l.nbSachets - (l.bonusSachets ?? 0);
    return `Pack de référencement ${l.produitCode} : ${payes} sachets${l.bonusSachets ? ` + ${l.bonusSachets} offerts` : ""}`;
  }
  if (l.forfait === "QUART") return `${l.produitCode} : quart de carton`;
  return l.produitCode;
}
