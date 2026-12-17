import Link from "next/link";
import { Repeat2 } from "lucide-react";
import { getStatsReassort } from "@/lib/queries/reassort";
import { resoudrePeriode } from "@/lib/utils/periode";

const PERIODES = [
  { id: "3j", label: "3 jours" },
  { id: "7j", label: "7 jours" },
  { id: "30j", label: "30 jours" },
  { id: "tout", label: "Tout" },
] as const;

// Ordre d'affichage des sections par rôle.
const GROUPES = [
  { titre: "Commerciaux terrain", roles: ["COMMERCIAL"] },
  { titre: "Superviseurs", roles: ["SUPERVISEUR"] },
  { titre: "Administrateurs", roles: ["ADMIN", "SUPER_ADMIN"] },
] as const;

const pct = (n: number) => `${String(n).replace(".", ",")} %`;

function Carte({ titre, valeur, sous }: { titre: string; valeur: string; sous: string }) {
  return (
    <div className="rounded-2xl bg-white p-4 shadow-sm ring-1 ring-slate-100 dark:bg-slate-900 dark:ring-slate-800">
      <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">{titre}</p>
      <p className="mt-1 text-2xl font-bold tabular-nums text-slate-900 dark:text-slate-100">{valeur}</p>
      <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">{sous}</p>
    </div>
  );
}

/** Réassort : % général de commandes de réassort et taux de réassort des clients qui ont déjà acheté. Admin / super admin. */
export async function ReassortSection({ periodeId, semaine }: { periodeId?: string; semaine?: string }) {
  const periode = resoudrePeriode({ periode: periodeId && ["3j", "7j", "30j", "tout"].includes(periodeId) ? periodeId : "30j" });
  const { global, parCommercial } = await getStatsReassort(periode.debut, periode.fin);
  const th = "px-2.5 py-2.5 text-right font-semibold";
  const td = "px-2.5 py-2.5 text-right tabular-nums";

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h2 className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wide text-[#1e3a8a] dark:text-blue-300">
          <Repeat2 size={14} /> Réassort des clients
        </h2>
        <div className="flex gap-1">
          {PERIODES.map((p) => (
            <Link
              key={p.id}
              href={`/admin/dashboard?reassort=${p.id}${semaine ? `&semaine=${semaine}` : ""}`}
              scroll={false}
              className={`rounded-full px-3 py-1 text-xs font-semibold ${
                periode.id === p.id ? "bg-[#1e3a8a] text-white" : "bg-slate-100 text-slate-600 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300"
              }`}
            >
              {p.label}
            </Link>
          ))}
        </div>
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <Carte
          titre="Réassort général"
          valeur={pct(global.pctReassort)}
          sous={`${global.reassorts} commande${global.reassorts > 1 ? "s" : ""} de réassort sur ${global.commandes} (${global.nouveaux} nouveau${global.nouveaux > 1 ? "x" : ""} client${global.nouveaux > 1 ? "s" : ""})`}
        />
        <Carte
          titre="Taux de réassort des anciens clients"
          valeur={pct(global.tauxClients)}
          sous={`${global.clientsReassortis} client${global.clientsReassortis > 1 ? "s" : ""} ont recommandé sur ${global.clientsAcheteurs} ayant déjà acheté`}
        />
      </div>

      {GROUPES.map((g) => {
        const lignes = parCommercial.filter((c) => (g.roles as readonly string[]).includes(c.role));
        if (lignes.length === 0) return null;
        return (
          <div key={g.titre} className="mt-3">
            <h3 className="mb-1.5 px-1 text-xs font-bold text-slate-700 dark:text-slate-200">
              {g.titre} <span className="font-medium text-slate-400">({lignes.length})</span>
            </h3>
            <div className="overflow-x-auto rounded-2xl bg-white shadow-sm ring-1 ring-slate-100 dark:bg-slate-900 dark:ring-slate-800">
              <table className="w-full min-w-[520px] text-sm">
                <thead className="text-[11px] uppercase tracking-wide text-slate-400">
                  <tr>
                    <th className="px-2.5 py-2.5 text-left font-semibold">Nom</th>
                    <th className={th}>Commandes</th>
                    <th className={th}>Nouveaux</th>
                    <th className={th}>Réassorts</th>
                    <th className={th}>% réassort</th>
                    <th className={th}>Clients qui recommandent</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {lignes.map((c) => (
                    <tr key={c.commercialId}>
                      <td className="px-2.5 py-2.5 font-medium text-slate-800 dark:text-slate-100">{c.nom}</td>
                      <td className={td}>{c.commandes}</td>
                      <td className={td}>{c.nouveaux}</td>
                      <td className={td}>{c.reassorts}</td>
                      <td className={`${td} font-semibold`}>{pct(c.pctReassort)}</td>
                      <td className={td}>
                        {c.clientsReassortis} / {c.clientsAcheteurs} <span className="text-slate-400">({pct(c.tauxClients)})</span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        );
      })}
      <p className="mt-2 text-xs text-slate-500 dark:text-slate-400">
        Commandes non annulées, client divers exclu. Période : {periode.libelle}.
      </p>
    </div>
  );
}

export function ReassortSkeleton() {
  return <div className="h-40 animate-pulse rounded-2xl bg-slate-100 dark:bg-slate-800" />;
}
