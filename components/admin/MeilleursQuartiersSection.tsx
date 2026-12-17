import Link from "next/link";
import { ChevronLeft, ChevronRight, Trophy } from "lucide-react";
import { getMeilleursParQuartier } from "@/lib/queries/meilleurs-quartiers";
import { ajouterJours, jourDouala, lundiDe } from "@/lib/utils/periode";
import { formatFcfa } from "@/lib/utils/format";

const FORMAT_JOUR = /^\d{4}-\d{2}-\d{2}$/;

const fmt = (j: string) => new Date(`${j}T12:00:00Z`).toLocaleDateString("fr-FR", { day: "numeric", month: "short", timeZone: "UTC" });

/** Meilleur point de vente de chaque quartier, par semaine (lundi-dimanche). `reassort` conserve la période de la section voisine. */
export async function MeilleursQuartiersSection({ semaine, reassort }: { semaine?: string; reassort?: string }) {
  const aujourdhui = jourDouala();
  const lundiCourant = lundiDe(aujourdhui);
  const demande = semaine && FORMAT_JOUR.test(semaine) ? lundiDe(semaine) : lundiCourant;
  const lundi = demande > lundiCourant ? lundiCourant : demande;
  const dimanche = ajouterJours(lundi, 6);
  const { lignes } = await getMeilleursParQuartier(lundi);

  const lien = (l: string) => {
    const sp = new URLSearchParams();
    if (reassort) sp.set("reassort", reassort);
    sp.set("semaine", l);
    return `/admin/dashboard?${sp.toString()}`;
  };
  const precedente = ajouterJours(lundi, -7);
  const suivante = ajouterJours(lundi, 7);
  const surCourante = lundi === lundiCourant;
  const nav = "flex h-8 w-8 items-center justify-center rounded-full bg-slate-100 text-slate-600 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300";

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h2 className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wide text-[#1e3a8a] dark:text-blue-300">
          <Trophy size={14} /> Meilleur point de vente par quartier
        </h2>
        <div className="flex items-center gap-2">
          <Link href={lien(precedente)} scroll={false} aria-label="Semaine précédente" className={nav}>
            <ChevronLeft size={16} />
          </Link>
          <span className="min-w-[10.5rem] text-center text-xs font-semibold text-slate-700 dark:text-slate-200">
            {fmt(lundi)} – {fmt(dimanche)} {surCourante && <span className="text-slate-400">(en cours)</span>}
          </span>
          {surCourante ? (
            <span aria-hidden className={`${nav} opacity-40`}>
              <ChevronRight size={16} />
            </span>
          ) : (
            <Link href={lien(suivante)} scroll={false} aria-label="Semaine suivante" className={nav}>
              <ChevronRight size={16} />
            </Link>
          )}
        </div>
      </div>

      <div className="overflow-x-auto rounded-2xl bg-white shadow-sm ring-1 ring-slate-100 dark:bg-slate-900 dark:ring-slate-800">
        {lignes.length === 0 ? (
          <p className="px-4 py-8 text-center text-sm text-slate-400 dark:text-slate-500">Aucune vente validée cette semaine.</p>
        ) : (
          <table className="w-full min-w-[480px] text-sm">
            <thead className="text-[11px] uppercase tracking-wide text-slate-400">
              <tr>
                <th className="px-3 py-2.5 text-left font-semibold">Quartier</th>
                <th className="px-3 py-2.5 text-left font-semibold">Meilleur point de vente</th>
                <th className="px-3 py-2.5 text-right font-semibold">Cartons</th>
                <th className="px-3 py-2.5 text-right font-semibold">Montant</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {lignes.map((l) => (
                <tr key={l.quartierCle}>
                  <td className="px-3 py-2.5 font-medium text-slate-800 dark:text-slate-100">
                    {l.quartier} <span className="text-xs font-normal text-slate-400">{l.ville}</span>
                  </td>
                  <td className="px-3 py-2.5 text-slate-700 dark:text-slate-200">
                    {l.pointVente} <span className="text-xs text-slate-400">({l.pointsVente} point{l.pointsVente > 1 ? "s" : ""} de vente actif{l.pointsVente > 1 ? "s" : ""})</span>
                  </td>
                  <td className="px-3 py-2.5 text-right font-semibold tabular-nums">{String(l.cartons).replace(".", ",")}</td>
                  <td className="px-3 py-2.5 text-right tabular-nums">{formatFcfa(l.ca)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      <p className="mt-2 text-xs text-slate-500 dark:text-slate-400">
        Semaine du lundi au dimanche. Cartons = cartons vendus + détail converti, HYPO et HTC confondus, commandes validées. Client divers exclu.
      </p>
    </div>
  );
}

export function MeilleursQuartiersSkeleton() {
  return <div className="h-40 animate-pulse rounded-2xl bg-slate-100 dark:bg-slate-800" />;
}
