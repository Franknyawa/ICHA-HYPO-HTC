"use client";

import { useState } from "react";
import { BadgePercent, ChevronDown } from "lucide-react";
import type { SurchargeVente } from "@/lib/utils/tarifs";

export type LignePrixVente = { id: string; code: string; libelle: string; prixActuel: number };
export type ValeursPrixVente = Record<string, number | "">;

export const ROLES_PRIX_VENTE = ["SUPER_ADMIN", "ADMIN", "SUPERVISEUR"];
export const peutModifierPrixVente = (role?: string | null) => ROLES_PRIX_VENTE.includes(role ?? "");

/** Prix saisis (> 0) au format attendu par le calcul et par le serveur. */
export function surchargesDepuis(valeurs: ValeursPrixVente): SurchargeVente[] {
  return Object.entries(valeurs)
    .filter(([, v]) => v !== "" && Number(v) > 0)
    .map(([produitId, v]) => ({ produitId, prixCarton: Number(v) }));
}

export function payloadPrixVente(valeurs: ValeursPrixVente, garder: boolean) {
  const surcharges = surchargesDepuis(valeurs);
  return surcharges.length > 0 ? { prixVente: { surcharges, garder } } : {};
}

const champ =
  "w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-right text-base tabular-nums text-slate-800 focus:border-[#359980] focus:outline-none focus:ring-2 focus:ring-[#359980]/20 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100";

/**
 * Prix du carton modifiable pour la vente en cours, produit par produit (superviseur / admin).
 * Laisser vide = prix habituel du client. Un choix : cette vente seulement, ou aussi les suivantes.
 */
export function PrixVenteEditeur({
  lignes,
  valeurs,
  onChange,
  garder,
  onGarder,
}: {
  lignes: LignePrixVente[];
  valeurs: ValeursPrixVente;
  onChange: (v: ValeursPrixVente) => void;
  garder: boolean;
  onGarder: (b: boolean) => void;
}) {
  const nb = surchargesDepuis(valeurs).length;
  const [ouvert, setOuvert] = useState(nb > 0);

  return (
    <div className="rounded-xl border border-slate-200 dark:border-slate-700">
      <button
        type="button"
        onClick={() => setOuvert((o) => !o)}
        aria-expanded={ouvert}
        className="flex w-full items-center gap-2 px-3 py-2.5 text-left"
      >
        <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-[#359980] text-white">
          <BadgePercent size={15} />
        </span>
        <span className="flex-1 text-sm font-semibold text-slate-800 dark:text-slate-100">Modifier le prix pour ce client</span>
        {nb > 0 && (
          <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-xs font-semibold text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300">
            {nb} produit{nb > 1 ? "s" : ""}
          </span>
        )}
        <ChevronDown size={16} className={`text-slate-400 transition-transform ${ouvert ? "" : "-rotate-90"}`} />
      </button>

      {ouvert && (
        <div className="space-y-3 border-t border-slate-100 px-3 py-3 dark:border-slate-800">
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Prix du carton pour cette vente. Laissez vide pour garder le prix habituel du client.
          </p>
          {lignes.map((l) => (
            <div key={l.id} className="grid grid-cols-[1fr_9rem] items-center gap-3">
              <div>
                <p className="text-sm font-semibold text-slate-800 dark:text-slate-100">{l.libelle}</p>
                <p className="text-xs text-slate-500 dark:text-slate-400">Prix actuel : {l.prixActuel.toLocaleString("fr-FR")} FCFA / carton</p>
              </div>
              <input
                type="number"
                inputMode="numeric"
                min={0}
                value={valeurs[l.id] ?? ""}
                onChange={(e) => onChange({ ...valeurs, [l.id]: e.target.value === "" ? "" : Number(e.target.value) })}
                placeholder="Nouveau prix"
                aria-label={`Nouveau prix du carton ${l.code}`}
                className={champ}
              />
            </div>
          ))}

          {nb > 0 && (
            <fieldset className="space-y-1.5 rounded-lg bg-slate-50 p-2.5 dark:bg-slate-900/60">
              <legend className="px-1 text-xs font-semibold text-slate-600 dark:text-slate-300">Ce prix vaut pour</legend>
              <label className="flex cursor-pointer items-start gap-2 text-sm text-slate-700 dark:text-slate-200">
                <input type="radio" name="portee-prix" checked={!garder} onChange={() => onGarder(false)} className="mt-1" />
                <span>Cette vente seulement</span>
              </label>
              <label className="flex cursor-pointer items-start gap-2 text-sm text-slate-700 dark:text-slate-200">
                <input type="radio" name="portee-prix" checked={garder} onChange={() => onGarder(true)} className="mt-1" />
                <span>Cette vente et les prochaines commandes de ce client</span>
              </label>
            </fieldset>
          )}
        </div>
      )}
    </div>
  );
}
