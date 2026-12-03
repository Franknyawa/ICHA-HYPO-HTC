import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireModule } from "@/lib/auth/rbac";
import { handleApiError } from "@/lib/api-errors";
import { clientsAyantAchete } from "@/lib/services/forfaits";

export const runtime = "nodejs";

/** Recherche légère d'un point de vente existant (nom, contact, repère) pour créer une commande au bureau. */
export async function GET(req: NextRequest) {
  try {
    await requireModule("commandes");
    const q = (req.nextUrl.searchParams.get("search") ?? "").trim();
    if (q.length < 2) return NextResponse.json({ data: [] });
    const data = await prisma.pointVente.findMany({
      where: {
        archivedAt: null,
        nom: { not: "CLIENT DIVERS" },
        OR: [
          { nom: { contains: q, mode: "insensitive" } },
          { vendeur: { contains: q, mode: "insensitive" } },
          { telephoneVendeur: { contains: q } },
          { patronNom: { contains: q, mode: "insensitive" } },
          { repere: { contains: q, mode: "insensitive" } },
        ],
      },
      take: 8,
      orderBy: { nom: "asc" },
      select: {
        id: true,
        nom: true,
        vendeur: true,
        telephoneVendeur: true,
        telephonePatron: true,
        typeId: true,
        ville: { select: { nom: true } },
        quartier: { select: { nom: true } },
      },
    });
    const dejaAchete = await clientsAyantAchete(prisma);
    return NextResponse.json({
      data: data.map((p) => ({
        id: p.id,
        nom: p.nom,
        vendeur: p.vendeur,
        telephoneVendeur: p.telephoneVendeur,
        telephonePatron: p.telephonePatron,
        aDejaAchete: dejaAchete.has(p.id),
        typeId: p.typeId,
        villeNom: p.ville?.nom ?? null,
        quartierNom: p.quartier?.nom ?? null,
      })),
    });
  } catch (error) {
    return handleApiError(error);
  }
}
