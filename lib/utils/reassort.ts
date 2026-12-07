// Réassort : une commande est « nouveau client » si c'est la première commande (non annulée) du client,
// « réassort » si le client en avait déjà une avant. Le client divers n'est jamais classé.

export type CommandeReassort = {
  id: string;
  pointVenteId: string;
  commercialId: string;
  dateCommande: Date;
  createdAt: Date;
};

export type StatReassort = {
  commandes: number;
  nouveaux: number;
  reassorts: number;
  /** Réassorts / commandes, en % (une décimale). */
  pctReassort: number;
  /** Clients ayant déjà acheté (au moins une commande jusqu'à la fin de la période). */
  clientsAcheteurs: number;
  /** Parmi eux, ceux qui ont passé au moins une commande de réassort sur la période. */
  clientsReassortis: number;
  /** clientsReassortis / clientsAcheteurs, en % (une décimale). */
  tauxClients: number;
};

export type StatReassortCommercial = StatReassort & { commercialId: string };

const pct = (a: number, b: number) => (b > 0 ? Math.round((a / b) * 1000) / 10 : 0);

const ordre = (a: CommandeReassort, b: CommandeReassort) =>
  a.dateCommande.getTime() - b.dateCommande.getTime() ||
  a.createdAt.getTime() - b.createdAt.getTime() ||
  (a.id < b.id ? -1 : 1);

/**
 * `commandes` : toutes les commandes non annulées des clients hors client divers (historique complet),
 * `debut` / `fin` : bornes de la période (null = sans borne).
 */
export function calculerReassort(
  commandes: CommandeReassort[],
  debut: Date | null,
  fin: Date | null
): { global: StatReassort; parCommercial: StatReassortCommercial[] } {
  const parClient = new Map<string, CommandeReassort[]>();
  for (const c of commandes) {
    const l = parClient.get(c.pointVenteId);
    if (l) l.push(c);
    else parClient.set(c.pointVenteId, [c]);
  }

  const dansPeriode = (c: CommandeReassort) => (!debut || c.dateCommande >= debut) && (!fin || c.dateCommande <= fin);
  const avantFin = (c: CommandeReassort) => !fin || c.dateCommande <= fin;

  type Acc = { commandes: number; nouveaux: number; reassorts: number; acheteurs: Set<string>; reassortis: Set<string> };
  const nouveauAcc = (): Acc => ({ commandes: 0, nouveaux: 0, reassorts: 0, acheteurs: new Set(), reassortis: new Set() });
  const global = nouveauAcc();
  const parCom = new Map<string, Acc>();
  const acc = (id: string) => {
    let a = parCom.get(id);
    if (!a) parCom.set(id, (a = nouveauAcc()));
    return a;
  };

  for (const [pvId, liste] of parClient) {
    liste.sort(ordre);
    liste.forEach((c, i) => {
      const a = acc(c.commercialId);
      if (avantFin(c)) {
        global.acheteurs.add(pvId);
        a.acheteurs.add(pvId);
      }
      if (!dansPeriode(c)) return;
      for (const x of [global, a]) {
        x.commandes += 1;
        if (i === 0) x.nouveaux += 1;
        else {
          x.reassorts += 1;
          x.reassortis.add(pvId);
        }
      }
    });
  }

  const fige = (x: Acc): StatReassort => ({
    commandes: x.commandes,
    nouveaux: x.nouveaux,
    reassorts: x.reassorts,
    pctReassort: pct(x.reassorts, x.commandes),
    clientsAcheteurs: x.acheteurs.size,
    clientsReassortis: x.reassortis.size,
    tauxClients: pct(x.reassortis.size, x.acheteurs.size),
  });

  return {
    global: fige(global),
    parCommercial: [...parCom.entries()].map(([commercialId, x]) => ({ commercialId, ...fige(x) })).filter((x) => x.commandes > 0 || x.clientsAcheteurs > 0),
  };
}

/** Type d'une commande dans la liste : première commande non annulée du client → NOUVEAU, sinon REASSORT. */
export function typeClientCommande(
  c: { id: string; dateCommande: Date },
  premiere: { id: string; dateCommande: Date } | undefined
): "NOUVEAU" | "REASSORT" {
  if (!premiere || premiere.id === c.id) return "NOUVEAU";
  return premiere.dateCommande.getTime() < c.dateCommande.getTime() ? "REASSORT" : "NOUVEAU";
}
