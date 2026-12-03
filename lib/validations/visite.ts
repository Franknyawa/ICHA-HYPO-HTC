import { z } from "zod";
import { prixVenteSchema } from "@/lib/validations/prix-vente";

// Bornes de plausibilité : au-delà, une saisie est forcément une erreur (ou
// une tentative d'abus) — et dépasserait la capacité des colonnes Int /
// Decimal(12,2) en base, ce qui ferait planter l'enregistrement en erreur 500.
const MAX_QUANTITE = 100_000;
const MAX_MONTANT = 1_000_000_000;

const gpsSchema = z.object({
  latitude: z.number().min(-90).max(90).optional().nullable(),
  longitude: z.number().min(-180).max(180).optional().nullable(),
  precisionGps: z.number().min(0).optional().nullable(),
});

const venteLigneSchema = z.object({
  produitCode: z.string(), // générique — ne se limite plus à HYPO/HTC
  nbSachets: z.number().int().min(0).max(MAX_QUANTITE).default(0),
  nbFilets: z.number().int().min(0).max(MAX_QUANTITE).default(0),
  nbCartons: z.number().int().min(0).max(MAX_QUANTITE).default(0),
  // Prix figés au moment de la saisie (base → type de boutique → grille).
  prixSachet: z.number().min(0).max(MAX_MONTANT).optional(),
  prixFilet: z.number().min(0).max(MAX_MONTANT).optional(),
  prixCarton: z.number().min(0).max(MAX_MONTANT).optional(),
  montant: z.number().min(0).max(MAX_MONTANT).optional(),
  // Vente au détail (sachets 100 F / filets 1 000 F), distincte de la règle carton / demi-carton.
  detail: z.boolean().default(false),
});

// Modes de paiement réels du terrain (Victor) : le crédit fait directement
// partie du mode plutôt que d'être une case séparée — "est-ce un crédit ?"
// et "combien reste-t-il dû ?" sont dérivés côté serveur à partir du mode.
const paiementSchema = z.object({
  uuidClient: z.string().uuid(),
  montant: z.number().min(0).max(MAX_MONTANT),
  modePaiement: z.enum(["ESPECES", "MOBILE_MONEY", "CREDIT_PARTIEL", "CREDIT_TOTAL"]),
});

const venteSchema = z.object({
  uuidClient: z.string().uuid(),
  clientId: z.string().uuid().optional().nullable(),
  // Peut être vide si la vente ne contient qu'un forfait (pack de référencement / quart de carton) : voir createVisiteSchema.
  lignes: z.array(venteLigneSchema),
  // Un seul montant global déclaré par le commercial (pas de prix par
  // produit saisi sur le terrain) — simplification volontaire du MVP.
  montantTotal: z.number().min(0).max(MAX_MONTANT),
  paiement: paiementSchema.optional(),
});

// Commande à livrer plus tard (distincte de la vente immédiate) — §22 CDC.
const commandeLigneSchema = z.object({
  produitCode: z.string(), // générique — ne se limite plus à HYPO/HTC
  nbSachets: z.number().int().min(0).max(MAX_QUANTITE).default(0),
  nbFilets: z.number().int().min(0).max(MAX_QUANTITE).default(0),
  nbCartons: z.number().int().min(0).max(MAX_QUANTITE).default(0),
  // Prix figés au moment de la saisie (base → type de boutique → grille).
  prixSachet: z.number().min(0).max(MAX_MONTANT).optional(),
  prixFilet: z.number().min(0).max(MAX_MONTANT).optional(),
  prixCarton: z.number().min(0).max(MAX_MONTANT).optional(),
  montant: z.number().min(0).max(MAX_MONTANT).optional(),
  // Vente au détail (sachets 100 F / filets 1 000 F), distincte de la règle carton / demi-carton.
  detail: z.boolean().default(false),
});

const commandeSchema = z.object({
  uuidClient: z.string().uuid(),
  clientId: z.string().uuid().optional().nullable(),
  lignes: z.array(commandeLigneSchema),
  montantTotal: z.number().min(0).max(MAX_MONTANT).optional(),
  modePaiement: z.enum(["ESPECES", "MOBILE_MONEY", "CREDIT_PARTIEL", "CREDIT_TOTAL"]).optional(),
  dateLivraisonPrevue: z.string().datetime().optional(),
});

const photoSchema = z.object({
  uuidClient: z.string().uuid(),
  // Soit l'URL https d'une photo déjà uploadée, soit (repli hors ligne) un
  // data URL png/jpeg que le serveur envoie lui-même au stockage avant
  // d'enregistrer la visite. Toute autre forme est refusée.
  url: z
    .string()
    .max(4_000_000, "Photo trop volumineuse.")
    .refine(
      (v) => /^https:\/\//i.test(v) || /^data:image\/(png|jpe?g);base64,/.test(v),
      "URL de photo invalide."
    ),
  type: z.string().default("POINT_VENTE"),
});

// Le point de vente peut être existant (pointVenteId) ou créé dans la
// foulée depuis le terrain (nouveauPointVente) — un commercial "recense"
// souvent un point de vente au moment même de la première visite (§2 CDC).
// Le quartier est saisi en texte libre : créé à la volée sous la ville
// choisie s'il n'existe pas déjà (find-or-create côté API), plutôt qu'une
// liste fermée qui obligerait à tout prévoir à l'avance.
const nouveauPointVenteSchema = z.object({
  uuidClient: z.string().uuid().optional(),
  nom: z.string().min(2),
  vendeur: z.string().optional(),
  telephoneVendeur: z.string().optional(),
  telephonePatron: z.string().optional(),
  repondantRole: z.enum(["PATRON", "GERANT", "EMPLOYE", "AUTRE"]).optional(),
  repondantFonction: z.string().max(120).optional(),
  patronNom: z.string().max(160).optional(),
  typeAutre: z.string().max(120).optional(),
  villeId: z.string().uuid(),
  quartierNom: z.string().optional(),
  repere: z.string().optional(),
  typeId: z.string().uuid().optional().nullable(),
  typesIds: z.array(z.string().uuid()).max(12).optional(),
  presentoir: z.boolean().default(false),
});

// Client indécis : pas encore fixé sur le nombre de cartons, à relancer plus tard.
const indecisSchema = z.object({
  uuidClient: z.string().uuid(),
  dateRelance: z.string().datetime(),
  cartonsEstimes: z.number().int().min(0).max(MAX_QUANTITE).optional(),
  note: z.string().max(500).optional(),
});

/** Échantillons donnés (sachets) : sortent du stock sans être facturés. */
export const echantillonsSchema = z
  .array(z.object({ produitCode: z.string().min(1).max(40), sachets: z.number().int().min(1).max(5000) }))
  .max(12);

export const createVisiteSchema = z
  .object({
    uuidClient: z.string().uuid(),
    // Pas de contrainte .uuid() stricte ici : les binômes créés par le seed
    // utilisent des identifiants lisibles ("seed-binome-1") plutôt que des
    // UUID générés, pour rester stables entre deux exécutions du seed.
    binomeId: z.string().optional().nullable(),
    dateVisite: z.string().datetime(), // ISO — généré côté PWA au moment de la saisie
    pointVenteId: z.string().uuid().optional(),
    nouveauPointVente: nouveauPointVenteSchema.optional(),
    /** Vente à un « client divers » : aucun point de vente créé, ni visite ; facture unique du jour. */
    clientDivers: z.boolean().optional(),
    /** Où l'achat a eu lieu (client divers) : ville détectée ou choisie + quartier saisi. */
    lieuDivers: z.object({ villeId: z.string().uuid(), quartierNom: z.string().trim().max(120).optional() }).optional(),
    vente: venteSchema.optional(),
    commande: commandeSchema.optional(),
    indecis: indecisSchema.optional(),
    photos: z.array(photoSchema).default([]),
    observation: z.string().optional(),
    echantillons: echantillonsSchema.optional(),
    /** Prix du carton modifié à la vente (superviseur / admin uniquement ; contrôlé côté serveur). */
    prixVente: prixVenteSchema.optional(),
    /** Pack de référencement (2 400 FCFA, une fois par client) : lignes construites par le serveur. */
    packReferencement: z.boolean().optional(),
    /** Quart de carton HYPO + HTC (un seul par vente) : lignes construites par le serveur. */
    quartCarton: z.boolean().optional(),
  })
  .merge(gpsSchema)
  .refine((d) => (!d.vente || d.vente.lignes.length > 0 || d.packReferencement || d.quartCarton) && (!d.commande || d.commande.lignes.length > 0 || d.packReferencement || d.quartCarton), {
    message: "Indiquez au moins une quantité.",
    path: ["lignes"],
  })
  .refine((data) => data.pointVenteId || data.nouveauPointVente || (data.clientDivers && data.vente), {
    message: "Un point de vente (existant ou nouveau) est requis.",
    path: ["pointVenteId"],
  });

export type CreateVisiteInput = z.infer<typeof createVisiteSchema>;
