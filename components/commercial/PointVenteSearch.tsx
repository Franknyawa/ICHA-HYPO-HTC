"use client";

import { useEffect, useState } from "react";
import { Search, MapPin, ImageOff, Phone, WifiOff } from "lucide-react";
import { chargerMe, rechercherPointsVenteLocal } from "@/lib/offline/referentiels";

export type ResultatRecherche = {
  id: string;
  nom: string;
  vendeur: string | null;
  telephoneVendeur: string | null;
  telephonePatron?: string | null;
  /** Le client a déjà une commande (hors annulée) : plus de pack de référencement. */
  aDejaAchete?: boolean;
  villeNom: string | null;
  quartierNom: string | null;
  typeId?: string | null;
  photoUrl: string | null;
  distanceKm?: number;
};

export function PointVenteSearch({
  onSelect,
}: {
  onSelect: (p: ResultatRecherche) => void;
}) {
  const [search, setSearch] = useState("");
  const [resultats, setResultats] = useState<ResultatRecherche[]>([]);
  const [loading, setLoading] = useState(false);
  const [gpsLoading, setGpsLoading] = useState(false);
  const [gpsError, setGpsError] = useState<string | null>(null);
  const [localOnly, setLocalOnly] = useState(false);
  // Le superviseur et l'admin voient le numéro du client (pour l'appeler en cas de réassort) ; le commercial, non.
  const [voitTelephone, setVoitTelephone] = useState(false);
  useEffect(() => {
    chargerMe()
      .then((m) => setVoitTelephone(["SUPERVISEUR", "ADMIN", "SUPER_ADMIN"].includes(m?.role)))
      .catch(() => {});
  }, []);

  async function lancerRecherche(params: { search?: string; lat?: number; lng?: number }) {
    setLoading(true);
    const sp = new URLSearchParams();
    if (params.search) sp.set("search", params.search);
    if (params.lat != null) sp.set("lat", String(params.lat));
    if (params.lng != null) sp.set("lng", String(params.lng));
    // En ligne : résultats du serveur (à jour, avec photos). Sinon, ou si le
    // serveur ne répond pas : recherche dans la copie locale des points de vente.
    let obtenus: ResultatRecherche[] | null = null;
    if (navigator.onLine) {
      try {
        const res = await fetch(`/api/points-vente/recherche?${sp.toString()}`);
        if (res.ok) obtenus = (await res.json()).data ?? [];
      } catch {
        // repli local ci-dessous
      }
    }
    setLocalOnly(obtenus === null);
    setResultats(obtenus ?? (await rechercherPointsVenteLocal(params)));
    setLoading(false);
  }

  function handleSearchChange(v: string) {
    setSearch(v);
    if (v.trim().length >= 2) {
      lancerRecherche({ search: v });
    } else {
      setResultats([]);
    }
  }

  function rechercherPresDeMoi() {
    setGpsError(null);
    if (!navigator.geolocation) {
      setGpsError("Géolocalisation non supportée.");
      return;
    }
    setGpsLoading(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        lancerRecherche({ lat: pos.coords.latitude, lng: pos.coords.longitude }).finally(() =>
          setGpsLoading(false)
        );
      },
      () => {
        setGpsError("Position indisponible (autorisation refusée ?).");
        setGpsLoading(false);
      },
      { enableHighAccuracy: true, timeout: 10000 }
    );
  }

  return (
    <div>
      <div className="relative mb-2">
        <Search
          size={16}
          className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 dark:text-slate-500"
        />
        <input
          type="text"
          value={search}
          onChange={(e) => handleSearchChange(e.target.value)}
          placeholder="Nom de la boutique ou du vendeur..."
          className="w-full rounded-xl border border-slate-300 bg-white py-3 pl-10 pr-3.5 text-base text-slate-900 placeholder:text-slate-400 transition-colors focus:border-[#359980] focus:outline-none focus:ring-2 focus:ring-[#359980]/20 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100 dark:placeholder:text-slate-500"
        />
      </div>

      <button
        type="button"
        onClick={rechercherPresDeMoi}
        disabled={gpsLoading}
        className="mb-3 flex w-full items-center justify-center gap-2 rounded-xl border border-slate-300 bg-white py-3 text-sm font-medium text-slate-700 hover:border-slate-400 disabled:opacity-60 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
      >
        <MapPin size={17} />
        {gpsLoading ? "Localisation..." : "Rechercher près de moi"}
      </button>
      {gpsError && <p className="mb-3 text-xs text-alert">{gpsError}</p>}

      {localOnly && (
        <p className="mb-2 flex items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400">
          <WifiOff size={13} /> Hors ligne — recherche dans la liste enregistrée sur le téléphone.
        </p>
      )}
      {loading && <p className="text-sm text-slate-400 dark:text-slate-500">Recherche...</p>}

      <div className="space-y-2">
        {resultats.map((r) => (
          <div key={r.id}>
          <button
            type="button"
            onClick={() => onSelect(r)}
            className="flex w-full items-center gap-3 rounded-xl border border-slate-200 bg-white p-3 text-left transition-colors hover:border-slate-300 dark:border-slate-800 dark:bg-slate-900"
          >
            {r.photoUrl ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={r.photoUrl} alt="" className="h-12 w-12 shrink-0 rounded-lg object-cover" />
            ) : (
              <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-300">
                <ImageOff size={16} />
              </div>
            )}
            <div className="min-w-0 flex-1">
              <p className="truncate font-medium text-slate-800 dark:text-slate-100">{r.nom}</p>
              <p className="truncate text-xs text-slate-500 dark:text-slate-400 dark:text-slate-500">
                {r.vendeur ?? "—"} · {r.villeNom ?? "—"}
                {r.quartierNom ? ` · ${r.quartierNom}` : ""}
              </p>
              {r.distanceKm != null && (
                <p className="text-xs font-medium text-brand">
                  {r.distanceKm < 1
                    ? `${Math.round(r.distanceKm * 1000)} m`
                    : `${r.distanceKm.toFixed(1)} km`}
                </p>
              )}
            </div>
            {r.telephoneVendeur && <Phone size={15} className="shrink-0 text-green-600" />}
          </button>
          {voitTelephone && (r.telephoneVendeur || r.telephonePatron) && (
            <p className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-1 px-1 text-xs font-semibold text-green-700 dark:text-green-400">
              {[r.telephoneVendeur, r.telephonePatron]
                .filter((t, i, arr): t is string => !!t && arr.indexOf(t) === i)
                .map((t) => (
                  <a key={t} href={`tel:${t.replace(/\s+/g, "")}`} className="inline-flex items-center gap-1.5 underline">
                    <Phone size={13} /> {t}
                  </a>
                ))}
            </p>
          )}
          </div>
        ))}
        {!loading && resultats.length === 0 && search.trim().length >= 2 && (
          <p className="text-sm text-slate-400 dark:text-slate-500">Aucun résultat.</p>
        )}
      </div>
    </div>
  );
}
