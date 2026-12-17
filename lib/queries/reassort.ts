import { prisma } from "@/lib/prisma";
import { calculerReassort, typeClientCommande, type CommandeReassort } from "@/lib/utils/reassort";
import { NOM_CLIENT_DIVERS } from "@/lib/services/client-divers";

/** Première commande non annulée de chaque client (pour badger la liste). Client divers exclu. */
export async function premieresCommandesParClient(pointVenteIds: string[]) {
  const ids = [...new Set(pointVenteIds)];
  if (ids.length === 0) return new Map<string, { id: string; dateCommande: Date }>();
  const rows = await prisma.commande.findMany({
    where: { pointVenteId: { in: ids }, statut: { not: "ANNULEE" } },
    orderBy: [{ dateCommande: "asc" }, { createdAt: "asc" }, { id: "asc" }],
    distinct: ["pointVenteId"],
    select: { id: true, pointVenteId: true, dateCommande: true },
  });
  return new Map(rows.map((r) => [r.pointVenteId, { id: r.id, dateCommande: r.dateCommande }]));
}

/** Ajoute `typeClient` (NOUVEAU / REASSORT, null pour le client divers) à chaque commande de la liste. */
export async function avecTypeClient<T extends { id: string; pointVenteId: string; dateCommande: Date; pointVente: { nom: string } }>(
  commandes: T[]
): Promise<(T & { typeClient: "NOUVEAU" | "REASSORT" | null })[]> {
  const premieres = await premieresCommandesParClient(commandes.filter((c) => c.pointVente.nom !== NOM_CLIENT_DIVERS).map((c) => c.pointVenteId));
  return commandes.map((c) => ({
    ...c,
    typeClient: c.pointVente.nom === NOM_CLIENT_DIVERS ? null : typeClientCommande(c, premieres.get(c.pointVenteId)),
  }));
}

export async function getStatsReassort(debut: Date | null, fin: Date | null) {
  const rows: CommandeReassort[] = await prisma.commande.findMany({
    where: { statut: { not: "ANNULEE" }, pointVente: { nom: { not: NOM_CLIENT_DIVERS } } },
    select: { id: true, pointVenteId: true, commercialId: true, dateCommande: true, createdAt: true },
  });
  const stats = calculerReassort(rows, debut, fin);
  const users = await prisma.user.findMany({ where: { id: { in: stats.parCommercial.map((c) => c.commercialId) } }, select: { id: true, prenom: true, nom: true, role: true } });
  const nom = new Map(users.map((u) => [u.id, `${u.prenom} ${u.nom}`.trim()]));
  const role = new Map(users.map((u) => [u.id, u.role as string]));
  return {
    global: stats.global,
    parCommercial: stats.parCommercial
      .map((c) => ({ ...c, nom: nom.get(c.commercialId) ?? "—", role: role.get(c.commercialId) ?? "COMMERCIAL" }))
      .sort((a, b) => b.commandes - a.commandes || a.nom.localeCompare(b.nom)),
  };
}
