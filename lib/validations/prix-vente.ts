import { z } from "zod";

/**
 * Prix du carton modifié au moment d'une vente (réassort) par un superviseur / admin.
 * `garder` : le prix devient aussi le prix négocié du client pour les prochaines commandes.
 */
export const prixVenteSchema = z.object({
  surcharges: z
    .array(z.object({ produitId: z.string().uuid(), prixCarton: z.number().positive().max(100_000_000) }))
    .max(20)
    .default([]),
  garder: z.boolean().default(false),
});
export type PrixVenteInput = z.infer<typeof prixVenteSchema>;
