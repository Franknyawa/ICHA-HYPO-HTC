import { prisma } from "@/lib/prisma";
import { repartirVente } from "@/lib/queries/rapports";
import { NOM_CLIENT_DIVERS } from "@/lib/services/client-divers";
import { debutJour, finJour, ajouterJours } from "@/lib/utils/periode";
import { meilleursParQuartier, type VentePv } from "@/lib/utils/meilleurs-quartiers";

/**
 * Meilleur point de vente de chaque quartier pour la semaine (lundi-dimanche, heure de Douala) commençant `lundi`.
 * Même base que « Ventes par produit » : commandes validées (EN_LIVRAISON / LIVREE), à la date de validation.
 * Cartons = cartons vendus + détail converti en cartons, tous produits. Le client divers n'est pas un point de vente.
 */
export async function getMeilleursParQuartier(lundi: string) {
  const debut = debutJour(lundi);
  const fin = finJour(ajouterJours(lundi, 6));
  const commandes = await prisma.commande.findMany({
    where: {
      statut: { in: ["EN_LIVRAISON", "LIVREE"] },
      valideeAt: { gte: debut, lte: fin },
      pointVente: { nom: { not: NOM_CLIENT_DIVERS } },
    },
    select: {
      montantTotal: true,
      pointVenteId: true,
      pointVente: { select: { nom: true, villeId: true, ville: { select: { nom: true } }, quartierId: true, quartier: { select: { nom: true } } } },
      lignes: {
        select: {
          nbSachets: true,
          nbFilets: true,
          nbCartons: true,
          detail: true,
          montant: true,
          produit: {
            select: {
              id: true, code: true, nom: true, gamme: true, sachetsParCarton: true, sachetsParFilet: true, filetsParCarton: true,
              prixSachet: true, prixFilet: true, prixCarton: true,
            },
          },
        },
      },
    },
  });

  const ventes: VentePv[] = [];
  for (const c of commandes) {
    const pv = c.pointVente;
    const cartons = repartirVente(c).lignes.reduce((t, l) => t + l.vol.gros + l.vol.detailEq, 0);
    ventes.push({
      quartierCle: pv.quartierId ?? `sans-${pv.villeId}`,
      quartierNom: pv.quartier?.nom ?? "Sans quartier",
      villeNom: pv.ville.nom,
      pointVenteId: c.pointVenteId,
      pointVenteNom: pv.nom,
      cartons,
      ca: Number(c.montantTotal),
    });
  }
  return { debut, fin, lignes: meilleursParQuartier(ventes) };
}
