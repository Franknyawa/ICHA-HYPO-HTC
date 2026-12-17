// Meilleur point de vente de chaque quartier sur une période (en cartons, tous produits confondus).

export type VentePv = {
  quartierCle: string;
  quartierNom: string;
  villeNom: string;
  pointVenteId: string;
  pointVenteNom: string;
  cartons: number;
  ca: number;
};

export type MeilleurQuartier = {
  quartierCle: string;
  quartier: string;
  ville: string;
  pointVente: string;
  cartons: number;
  ca: number;
  /** Nombre de points de vente ayant acheté dans le quartier sur la période. */
  pointsVente: number;
};

/** `ventes` : une ligne par vente de point de vente (plusieurs lignes possibles pour un même point de vente). */
export function meilleursParQuartier(ventes: VentePv[]): MeilleurQuartier[] {
  const parQuartier = new Map<string, { quartier: string; ville: string; pvs: Map<string, { nom: string; cartons: number; ca: number }> }>();
  for (const v of ventes) {
    let q = parQuartier.get(v.quartierCle);
    if (!q) parQuartier.set(v.quartierCle, (q = { quartier: v.quartierNom, ville: v.villeNom, pvs: new Map() }));
    const p = q.pvs.get(v.pointVenteId) ?? { nom: v.pointVenteNom, cartons: 0, ca: 0 };
    p.cartons += v.cartons;
    p.ca += v.ca;
    q.pvs.set(v.pointVenteId, p);
  }
  const out: MeilleurQuartier[] = [];
  for (const [quartierCle, q] of parQuartier) {
    const [meilleur] = [...q.pvs.values()].sort((a, b) => b.cartons - a.cartons || b.ca - a.ca || a.nom.localeCompare(b.nom));
    if (!meilleur || meilleur.cartons <= 0) continue;
    out.push({
      quartierCle,
      quartier: q.quartier,
      ville: q.ville,
      pointVente: meilleur.nom,
      cartons: Math.round(meilleur.cartons * 10) / 10,
      ca: Math.round(meilleur.ca),
      pointsVente: q.pvs.size,
    });
  }
  return out.sort((a, b) => b.cartons - a.cartons || a.quartier.localeCompare(b.quartier));
}
