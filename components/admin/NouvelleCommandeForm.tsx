"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { BadgePercent, Crosshair, Search, UserPlus, Users, X } from "lucide-react";
import { apiFetch, ApiError } from "@/lib/client/apiFetch";
import { ForfaitsEditeur, montantForfaits, payloadForfaits } from "@/components/ForfaitsEditeur";
import { PrixVenteEditeur, payloadPrixVente, surchargesDepuis, type ValeursPrixVente } from "@/components/PrixVenteEditeur";
import { PrixClientEditeur, erreurPrix, etatVide, payloadPrix, versTarifs, nbProduitsNegocies, type EtatPrix } from "@/components/admin/PrixClientEditeur";
import { preparerCommande, type ProduitForm, type QuantitesParCode } from "@/lib/utils/commande-terrain";
import { appliquerSurcharges, prixUnitaires, type PalierTarif, type PrixClientTarif, type PrixTypeTarif } from "@/lib/utils/tarifs";
import { BlocPaiement, QuantitesProduit, QuantitesDetail, CaseVenteDetail, ChampEchantillon, payloadEchantillons, type EchantillonsSaisis, type ModePaiementTerrain } from "@/components/commercial/form-ui";
import { formatFcfa } from "@/lib/utils/format";
import { trierProduits } from "@/lib/utils/produits-ordre";

type PV = {
  id: string;
  nom: string;
  vendeur: string | null;
  telephoneVendeur: string | null;
  telephonePatron?: string | null;
  /** Le client a déjà une commande (hors annulée) : plus de pack de référencement. */
  aDejaAchete?: boolean;
  typeId: string | null;
  villeNom: string | null;
  quartierNom: string | null;
};

const champ =
  "w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-sm text-slate-800 placeholder:text-slate-400 focus:border-[#359980] focus:outline-none focus:ring-2 focus:ring-[#359980]/20 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100";

function Section({ titre, aide, children }: { titre: string; aide?: string; children: React.ReactNode }) {
  return (
    <section className="rounded-2xl bg-white p-5 shadow-sm ring-1 ring-slate-100 dark:bg-slate-900 dark:ring-slate-800">
      <h2 className="text-sm font-bold uppercase tracking-wide text-[#1e3a8a] dark:text-blue-300">{titre}</h2>
      {aide && <p className="mb-3 text-xs text-slate-500 dark:text-slate-400">{aide}</p>}
      <div className={aide ? "" : "mt-3"}>{children}</div>
    </section>
  );
}

function Etiquette({ texte, children }: { texte: string; children: React.ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1 block text-xs font-medium text-slate-500 dark:text-slate-400">{texte}</span>
      {children}
    </label>
  );
}

export function NouvelleCommandeForm({
  villes,
  types,
  commerciaux,
  produits: produitsRecus,
  prixParType,
  paliers,
  modif,
  peutAntidater = false,
  remiseBureauPct = 0,
}: {
  villes: { id: string; nom: string }[];
  types: { id: string; nom: string }[];
  commerciaux: { id: string; nom: string; prenom: string }[];
  produits: ProduitForm[];
  prixParType: PrixTypeTarif[];
  paliers: PalierTarif[];
  /** Admin / super admin : saisie d'une commande à une date passée + tarif du personnel du bureau. */
  peutAntidater?: boolean;
  remiseBureauPct?: number;
  /** Mode modification d'une commande existante (client non modifiable). */
  modif?: {
    id: string;
    pv: PV;
    quantites: QuantitesParCode;
    quantitesDetail: QuantitesParCode;
    modePaiement: string | null;
    livraison: string;
    commercialId: string;
    /** Pack / quart déjà sur la commande : conservés tels quels à l'enregistrement. */
    forfaits?: { texte: string; montant: number }[];
  };
}) {
  const router = useRouter();
  const produits = useMemo(() => trierProduits(produitsRecus), [produitsRecus]);

  const [mode, setMode] = useState<"EXISTANT" | "NOUVEAU" | "DIVERS">("EXISTANT");
  const [recherche, setRecherche] = useState("");
  const [resultats, setResultats] = useState<PV[]>([]);
  const [choisi, setChoisi] = useState<PV | null>(modif?.pv ?? null);

  const [nom, setNom] = useState("");
  const [contact, setContact] = useState("");
  const [telephone, setTelephone] = useState("");
  const [villeId, setVilleId] = useState("");
  const [quartier, setQuartier] = useState("");
  const [repere, setRepere] = useState("");
  const [typeId, setTypeId] = useState("");
  const [gps, setGps] = useState<{ lat: number; lng: number; precision: number } | null>(null);
  const [gpsEnCours, setGpsEnCours] = useState(false);
  const [gpsErreur, setGpsErreur] = useState<string | null>(null);
  const [similaires, setSimilaires] = useState<PV[]>([]);
  const [echantillons, setEchantillons] = useState<EchantillonsSaisis>({});

  const [quantites, setQuantites] = useState<QuantitesParCode>(modif?.quantites ?? {});
  const [detailActif, setDetailActif] = useState(Object.keys(modif?.quantitesDetail ?? {}).length > 0);
  const [quantitesDetail, setQuantitesDetail] = useState<QuantitesParCode>(modif?.quantitesDetail ?? {});
  const [modePaiement, setModePaiement] = useState<ModePaiementTerrain>((modif?.modePaiement as ModePaiementTerrain | null) ?? "ESPECES");
  const [acompte, setAcompte] = useState(0);
  const [livraison, setLivraison] = useState(modif?.livraison ?? "");
  const [dateCmd, setDateCmd] = useState("");
  const [tarifBureau, setTarifBureau] = useState(false);
  const remiseActive = peutAntidater && tarifBureau && detailActif ? remiseBureauPct : 0;
  const [commercialId, setCommercialId] = useState(modif?.commercialId ?? "");

  const [envoi, setEnvoi] = useState(false);
  const [erreur, setErreur] = useState<string | null>(null);

  useEffect(() => {
    if (mode !== "EXISTANT" || choisi || recherche.trim().length < 2) {
      setResultats([]);
      return;
    }
    const t = setTimeout(() => {
      apiFetch<{ data: PV[] }>(`/api/commandes/points-vente?search=${encodeURIComponent(recherche.trim())}`)
        .then((d) => setResultats(d.data ?? []))
        .catch(() => setResultats([]));
    }, 250);
    return () => clearTimeout(t);
  }, [recherche, mode, choisi]);

  // Nouveau client : avant de le créer, on vérifie qu'il n'existe pas déjà (nom, contact ou téléphone proches).
  useEffect(() => {
    const q = nom.trim();
    if (mode !== "NOUVEAU" || modif || q.length < 3) {
      setSimilaires([]);
      return;
    }
    const t = setTimeout(() => {
      apiFetch<{ data: PV[] }>(`/api/commandes/points-vente?search=${encodeURIComponent(q)}`)
        .then((d) => setSimilaires(d.data ?? []))
        .catch(() => setSimilaires([]));
    }, 300);
    return () => clearTimeout(t);
  }, [nom, mode, modif]);

  function capturerPosition() {
    setGpsErreur(null);
    if (!navigator.geolocation) return setGpsErreur("Géolocalisation non supportée par ce navigateur.");
    setGpsEnCours(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setGps({ lat: pos.coords.latitude, lng: pos.coords.longitude, precision: pos.coords.accuracy });
        setGpsEnCours(false);
      },
      () => {
        setGpsErreur("Impossible de récupérer la position (autorisation refusée ?).");
        setGpsEnCours(false);
      },
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 }
    );
  }

  // Prix négociés du client choisi (grossiste) : appliqués automatiquement, le serveur recalcule de toute façon.
  const [negocie, setNegocie] = useState<{ id: string; prixClient: PrixClientTarif[]; paliersClient: PalierTarif[] } | null>(null);
  const choisiId = mode === "EXISTANT" ? choisi?.id ?? null : null;
  useEffect(() => {
    if (!choisiId) return;
    let annule = false;
    fetch(`/api/points-vente/${choisiId}/prix`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (!annule && d) setNegocie({ id: choisiId, prixClient: d.prixClient ?? [], paliersClient: d.paliersClient ?? [] });
      })
      .catch(() => {});
    return () => {
      annule = true;
    };
  }, [choisiId]);
  // Nouveau client : prix négociés saisis au recensement, appliqués dès la première commande.
  const [prixSaisis, setPrixSaisis] = useState<EtatPrix>(() => etatVide(produitsRecus));
  const produitsPrix = useMemo(() => produits.map((p) => ({ id: p.id, code: p.code, prixCarton: p.prixCarton })), [produits]);
  const prixNouveau = useMemo(() => (mode === "NOUVEAU" ? versTarifs(produitsPrix, prixSaisis) : null), [mode, produitsPrix, prixSaisis]);
  const prixHabituels = mode === "NOUVEAU" ? prixNouveau : negocie && negocie.id === choisiId ? negocie : null;
  // Prix du carton modifié pour CETTE vente (client existant) ; « garder » = aussi pour les prochaines commandes.
  const [prixVenteSaisis, setPrixVenteSaisis] = useState<ValeursPrixVente>({});
  const [garderPrix, setGarderPrix] = useState(false);
  useEffect(() => {
    setPrixVenteSaisis({});
    setGarderPrix(false);
  }, [choisiId]);
  const surcharges = !modif && mode === "EXISTANT" && choisiId ? surchargesDepuis(prixVenteSaisis) : [];
  const prixNegocies = useMemo(
    () => (surcharges.length ? appliquerSurcharges(prixHabituels ?? {}, surcharges) : prixHabituels),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [prixHabituels, JSON.stringify(surcharges)]
  );
  const aPrixNegocies = !!prixNegocies && ((prixNegocies.prixClient?.length ?? 0) > 0 || (prixNegocies.paliersClient?.length ?? 0) > 0);

  const typeEffectif = mode === "DIVERS" ? null : mode === "EXISTANT" ? choisi?.typeId ?? null : typeId || null;
  const lignesPrixVente = produits.map((p) => ({
    id: p.id,
    code: p.code,
    libelle: p.nom || p.code,
    prixActuel: prixUnitaires(p, { typeId: typeEffectif, prixParType, paliers, prixClient: prixHabituels?.prixClient, paliersClient: prixHabituels?.paliersClient, cartons: quantites[p.code]?.cartons ?? 0 }).carton,
  }));
  const commande = useMemo(
    () => preparerCommande(produits, quantites, { typeId: typeEffectif, prixParType, paliers, prixClient: prixNegocies?.prixClient, paliersClient: prixNegocies?.paliersClient }, detailActif ? quantitesDetail : undefined, remiseActive),
    [produits, quantites, typeEffectif, prixParType, paliers, prixNegocies, detailActif, quantitesDetail, remiseActive]
  );
  // Forfaits : pack de référencement (premier achat du client, une seule fois) et quart de carton HYPO + HTC.
  const [pack, setPack] = useState(false);
  const [quart, setQuart] = useState(false);
  const packDispo = !modif && (mode === "EXISTANT" ? !!choisi && !choisi.aDejaAchete : true);
  const packEff = pack && packDispo;
  const quartEff = quart && !modif;
  useEffect(() => { setPack(false); }, [choisiId, mode]);
  const montantForfait = montantForfaits(produits, packEff, quartEff);
  const totalCommande = commande.total + montantForfait + (modif?.forfaits ?? []).reduce((t, f) => t + f.montant, 0);
  const sousTotauxDetail = useMemo(
    () => preparerCommande(produits, {}, { typeId: typeEffectif, prixParType, paliers, prixClient: prixNegocies?.prixClient, paliersClient: prixNegocies?.paliersClient }, quantitesDetail, remiseActive).sousTotauxDetail,
    [produits, typeEffectif, prixParType, paliers, prixNegocies, quantitesDetail, remiseActive]
  );

  function majDetail(code: string, cle: "sachets" | "filets" | "cartons", v: number) {
    setQuantitesDetail((prev) => ({ ...prev, [code]: { ...(prev[code] ?? { sachets: 0, filets: 0, cartons: 0 }), [cle]: v } }));
  }

  function majQuantite(code: string, cle: "sachets" | "filets" | "cartons", v: number) {
    setQuantites((prev) => ({ ...prev, [code]: { ...(prev[code] ?? { sachets: 0, filets: 0, cartons: 0 }), [cle]: v } }));
  }

  async function valider(e: React.FormEvent) {
    e.preventDefault();
    setErreur(null);
    if (commande.lignes.length === 0 && !packEff && !quartEff && !(modif?.forfaits?.length)) return setErreur("Indiquez au moins une quantité.");
    if (!modif && !commercialId) return setErreur("Choisissez le commercial concerné (ou « Bureau »).");
    // Une vente uniquement au détail va sur le « client divers » : pas de client à choisir.
    const soloDetail = !modif && !packEff && !quartEff && commande.lignes.every((l) => l.detail);
    if (!soloDetail && !modif && mode !== "DIVERS") {
      if (mode === "EXISTANT" && !choisi) return setErreur("Choisissez le point de vente dans la liste.");
      if (mode === "NOUVEAU" && (nom.trim().length < 2 || !villeId)) return setErreur("Indiquez le nom du client et sa ville.");
      if (mode === "NOUVEAU") {
        const e = erreurPrix(produitsPrix, prixSaisis);
        if (e) return setErreur(`Prix négociés — ${e}`);
      }
    }

    setEnvoi(true);
    try {
      await apiFetch(modif ? `/api/commandes/${modif.id}` : "/api/commandes", {
        method: modif ? "PUT" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...(mode === "DIVERS" && !modif
            ? { clientDivers: true, lieuDivers: (villeId || villes.find((v) => v.nom.toLowerCase() === "douala")?.id) ? { villeId: villeId || villes.find((v) => v.nom.toLowerCase() === "douala")!.id, quartierNom: quartier.trim() || undefined } : undefined }
            : modif || soloDetail
            ? {}
            : mode === "EXISTANT"
            ? { pointVenteId: choisi!.id }
            : {
                nouveauPointVente: {
                  nom: nom.trim(),
                  vendeur: contact.trim() || undefined,
                  telephoneVendeur: telephone.trim() || undefined,
                  villeId,
                  quartierNom: quartier.trim() || undefined,
                  repere: repere.trim() || undefined,
                  typeId: typeId || undefined,
                  ...(gps ? { latitude: gps.lat, longitude: gps.lng, precisionGps: Math.round(gps.precision * 100) / 100 } : {}),
                },
              }),
          ...(surcharges.length > 0 && !soloDetail ? payloadPrixVente(prixVenteSaisis, garderPrix) : {}),
          ...(!modif && !soloDetail && mode === "NOUVEAU" && payloadPrix(produitsPrix, prixSaisis) ? { prixNegocies: payloadPrix(produitsPrix, prixSaisis) } : {}),
          commercialId: commercialId && commercialId !== "BUREAU" ? commercialId : undefined,
          lignes: commande.lignes.map((l) => ({
            produitCode: l.produitCode,
            nbSachets: l.nbSachets,
            nbFilets: l.nbFilets,
            nbCartons: l.nbCartons,
            detail: l.detail ?? false,
          })),
          modePaiement,
          ...(!modif ? payloadForfaits(packEff, quartEff) : {}),
          ...(!modif && payloadEchantillons(echantillons).length > 0 ? { echantillons: payloadEchantillons(echantillons) } : {}),
          ...(!modif && peutAntidater && dateCmd ? { dateCommande: dateCmd } : {}),
          ...(!modif && remiseActive > 0 ? { tarifBureau: true } : {}),
          ...(modif
            ? { dateLivraisonPrevue: livraison || null }
            : { dateLivraisonPrevue: livraison ? new Date(livraison).toISOString() : undefined }),
        }),
      });
      // Commande antidatée : on ouvre la liste sur CE jour-là, sinon elle se perd dans les pages d'anciennes commandes.
      router.push(!modif && peutAntidater && dateCmd ? `/admin/commandes?dateFrom=${dateCmd}&dateTo=${dateCmd}` : "/admin/commandes");
      router.refresh();
    } catch (err) {
      setErreur(err instanceof ApiError ? err.message : "Échec de l'enregistrement.");
      setEnvoi(false);
    }
  }

  return (
    <form onSubmit={valider} className="mx-auto grid max-w-5xl gap-4 lg:grid-cols-[1.4fr_1fr]">
      <div className="space-y-4">
        <Section titre="Client" aide={modif ? "Le client d'une commande ne se change pas : annulez-la et saisissez-en une nouvelle si besoin." : "Un nouveau client est ajouté automatiquement à la liste des points de vente. Une vente uniquement au détail se facture au « CLIENT DIVERS » : aucun client à choisir."}>
          {modif ? (
            <div className="rounded-xl bg-blue-50 px-4 py-3 dark:bg-slate-800">
              <p className="font-semibold text-slate-800 dark:text-slate-100">{modif.pv.nom}</p>
              <p className="text-xs text-slate-500 dark:text-slate-400">{[modif.pv.vendeur, modif.pv.quartierNom, modif.pv.villeNom].filter(Boolean).join(" · ")}</p>
            </div>
          ) : (<>
          <div className="mb-4 grid grid-cols-3 gap-1.5 rounded-xl bg-slate-100 p-1 dark:bg-slate-800">
            {([
              ["EXISTANT", "Point de vente existant", Search],
              ["NOUVEAU", "Nouveau client", UserPlus],
              ["DIVERS", "Client divers", Users],
            ] as const).map(([id, label, Icone]) => (
              <button
                key={id}
                type="button"
                onClick={() => setMode(id)}
                className={`flex items-center justify-center gap-1.5 rounded-lg px-2 py-2.5 text-xs font-semibold transition-all ${
                  mode === id ? "bg-white text-[#1e3a8a] shadow dark:bg-slate-950 dark:text-blue-300" : "text-slate-500 dark:text-slate-400"
                }`}
              >
                <Icone size={14} /> {label}
              </button>
            ))}
          </div>

          {mode === "DIVERS" ? (
            <div className="space-y-3">
              <p className="rounded-xl bg-amber-50 px-4 py-3 text-xs font-medium text-amber-800 dark:bg-slate-800 dark:text-amber-300">
                Client divers : aucune fiche client n&apos;est créée. Indiquez le lieu et les quantités achetées ; les ventes au détail rejoignent la facture unique de la journée.
              </p>
              <div className="grid grid-cols-2 gap-3">
                <Etiquette texte="Ville">
                  <select className={champ} value={villeId || villes.find((v) => v.nom.toLowerCase() === "douala")?.id || ""} onChange={(e) => setVilleId(e.target.value)}>
                    {villes.map((v) => (
                      <option key={v.id} value={v.id}>{v.nom}</option>
                    ))}
                  </select>
                </Etiquette>
                <Etiquette texte="Quartier">
                  <input className={champ} value={quartier} onChange={(e) => setQuartier(e.target.value)} placeholder="Ex : Akwa" />
                </Etiquette>
              </div>
            </div>
          ) : mode === "EXISTANT" ? (
            choisi ? (
              <div className="flex items-start justify-between gap-3 rounded-xl bg-blue-50 px-4 py-3 dark:bg-slate-800">
                <div>
                  <p className="font-semibold text-slate-800 dark:text-slate-100">{choisi.nom}</p>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    {[choisi.vendeur, choisi.quartierNom, choisi.villeNom].filter(Boolean).join(" · ")}
                  </p>
                </div>
                <button type="button" onClick={() => setChoisi(null)} aria-label="Changer de client" className="rounded-lg p-1.5 text-slate-400 hover:bg-white dark:hover:bg-slate-900">
                  <X size={15} />
                </button>
              </div>
            ) : (
              <div className="relative">
                <Search size={15} className="pointer-events-none absolute left-3.5 top-3 text-slate-400" />
                <input className={`${champ} pl-9`} placeholder="Nom du point de vente, contact ou téléphone…" value={recherche} onChange={(e) => setRecherche(e.target.value)} />
                {resultats.length > 0 && (
                  <ul className="mt-2 divide-y divide-slate-100 overflow-hidden rounded-xl border border-slate-200 dark:divide-slate-800 dark:border-slate-700">
                    {resultats.map((p) => (
                      <li key={p.id}>
                        <button
                          type="button"
                          onClick={() => {
                            setChoisi(p);
                            setResultats([]);
                          }}
                          className="w-full px-4 py-2.5 text-left hover:bg-slate-50 dark:hover:bg-slate-800"
                        >
                          <p className="text-sm font-medium text-slate-800 dark:text-slate-100">{p.nom}</p>
                          <p className="text-xs text-slate-500">{[p.vendeur, p.quartierNom, p.villeNom].filter(Boolean).join(" · ")}</p>
                        </button>
                        {[p.telephoneVendeur, p.telephonePatron].some(Boolean) && (
                          <p className="flex flex-wrap gap-x-4 px-4 pb-2.5 text-xs font-semibold text-[#1e3a8a] dark:text-blue-300">
                            {[p.telephoneVendeur, p.telephonePatron].filter((t, i, a): t is string => !!t && a.indexOf(t) === i).map((t) => (
                              <a key={t} href={`tel:${t.replace(/\s+/g, "")}`} className="underline">{t}</a>
                            ))}
                          </p>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
                {recherche.trim().length >= 2 && resultats.length === 0 && (
                  <p className="mt-2 text-xs text-slate-500">
                    Aucun résultat.{" "}
                    <button type="button" onClick={() => { setMode("NOUVEAU"); setNom(recherche.trim()); }} className="font-semibold text-[#1e3a8a] underline dark:text-blue-300">
                      Créer ce client
                    </button>
                  </p>
                )}
              </div>
            )
          ) : (
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="sm:col-span-2">
                <Etiquette texte="Nom du point de vente *">
                  <input className={champ} value={nom} onChange={(e) => setNom(e.target.value)} placeholder="Ex : Boutique Mbarga" />
                </Etiquette>
                {similaires.length > 0 && (
                  <div className="mt-2 rounded-xl border border-amber-200 bg-amber-50 p-3 dark:border-amber-900/50 dark:bg-slate-800">
                    <p className="mb-1.5 text-xs font-semibold text-amber-800 dark:text-amber-300">
                      Ce client existe peut-être déjà. Sélectionnez-le pour lui affecter la vente :
                    </p>
                    <ul className="divide-y divide-amber-100 dark:divide-slate-700">
                      {similaires.map((p) => (
                        <li key={p.id}>
                          <button
                            type="button"
                            onClick={() => {
                              setChoisi(p);
                              setMode("EXISTANT");
                              setSimilaires([]);
                            }}
                            className="w-full py-2 text-left hover:opacity-80"
                          >
                            <p className="text-sm font-medium text-slate-800 dark:text-slate-100">{p.nom}</p>
                            <p className="text-xs text-slate-500">{[p.vendeur, p.telephoneVendeur, p.quartierNom, p.villeNom].filter(Boolean).join(" · ")}</p>
                          </button>
                        </li>
                      ))}
                    </ul>
                    <p className="mt-1.5 text-[11px] text-slate-500">Aucun ne correspond ? Continuez : le client sera recensé.</p>
                  </div>
                )}
              </div>
              <Etiquette texte="Personne à contacter">
                <input className={champ} value={contact} onChange={(e) => setContact(e.target.value)} />
              </Etiquette>
              <Etiquette texte="Téléphone">
                <input className={champ} inputMode="tel" value={telephone} onChange={(e) => setTelephone(e.target.value)} />
              </Etiquette>
              <Etiquette texte="Ville *">
                <select className={champ} value={villeId} onChange={(e) => setVilleId(e.target.value)}>
                  <option value="">Choisir…</option>
                  {villes.map((v) => (
                    <option key={v.id} value={v.id}>{v.nom}</option>
                  ))}
                </select>
              </Etiquette>
              <Etiquette texte="Quartier">
                <input className={champ} value={quartier} onChange={(e) => setQuartier(e.target.value)} placeholder="Écrire le quartier" />
              </Etiquette>
              <div className="sm:col-span-2">
                <Etiquette texte="Repère exact">
                  <input className={champ} value={repere} onChange={(e) => setRepere(e.target.value)} placeholder="Ex : en face de la pharmacie" />
                </Etiquette>
              </div>
              <div className="sm:col-span-2">
                <Etiquette texte="Position GPS de la boutique">
                  <div className="flex flex-wrap items-center gap-3">
                    <button
                      type="button"
                      onClick={capturerPosition}
                      disabled={gpsEnCours}
                      className="inline-flex items-center gap-2 rounded-xl bg-[#1e3a8a] px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-60"
                    >
                      <Crosshair size={16} />
                      {gpsEnCours ? "Localisation…" : gps ? "Mettre à jour la position" : "Récupérer la position"}
                    </button>
                    {gps && (
                      <span className="text-xs text-slate-600 dark:text-slate-300">
                        {gps.lat.toFixed(5)}, {gps.lng.toFixed(5)} (± {Math.round(gps.precision)} m)
                      </span>
                    )}
                  </div>
                  <span className="mt-1 block text-[11px] text-slate-500">À faire une fois sur place, devant la boutique : la localisation exacte sera enregistrée.</span>
                  {gpsErreur && <span className="mt-1 block text-xs text-red-600">{gpsErreur}</span>}
                </Etiquette>
              </div>
              <div className="sm:col-span-2">
                <Etiquette texte="Type de boutique (détermine les prix)">
                  <select className={champ} value={typeId} onChange={(e) => setTypeId(e.target.value)}>
                    <option value="">Non précisé — prix de base</option>
                    {types.map((t) => (
                      <option key={t.id} value={t.id}>{t.nom}</option>
                    ))}
                  </select>
                </Etiquette>
              </div>
              <div className="sm:col-span-2 rounded-xl border border-slate-200 p-3 dark:border-slate-700">
                <p className="flex items-center gap-1.5 text-sm font-bold text-slate-800 dark:text-slate-100">
                  <BadgePercent size={15} className="text-[#359980]" /> Prix négociés avec ce client (facultatif)
                  {nbProduitsNegocies(prixSaisis) > 0 && <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-[11px] font-semibold text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300">actifs</span>}
                </p>
                <p className="mb-3 mt-1 text-xs text-slate-500 dark:text-slate-400">
                  Si ce grossiste a un tarif propre, saisissez-le ici : il s&apos;applique dès cette première commande et à toutes les suivantes. Modifiable ensuite sur sa fiche.
                </p>
                <PrixClientEditeur produits={produitsPrix} etat={prixSaisis} onChange={setPrixSaisis} />
              </div>
            </div>
          )}
          </>)}
        </Section>

        <Section titre="Produits commandés" aide="En cartons (0,5 = demi-carton). Les prix sont appliqués automatiquement : prix de base, type de boutique, puis grille par quantité.">
          <div className="space-y-3">
            {produits.map((p) => (
              <QuantitesProduit
                key={p.id}
                nom={p.nom}
                valeur={quantites[p.code] ?? { sachets: 0, filets: 0, cartons: 0 }}
                onChange={(cle, v) => majQuantite(p.code, cle, v)}
                sousTotal={commande.sousTotaux.get(p.code) ?? 0}
              />
            ))}
          </div>
          {!modif && mode === "EXISTANT" && choisi && (
            <div className="mt-4">
              <PrixVenteEditeur lignes={lignesPrixVente} valeurs={prixVenteSaisis} onChange={setPrixVenteSaisis} garder={garderPrix} onGarder={setGarderPrix} />
            </div>
          )}
          {modif?.forfaits && modif.forfaits.length > 0 && (
            <div className="mt-4 rounded-xl border border-slate-200 px-4 py-3 text-xs text-slate-600 dark:border-slate-700 dark:text-slate-300">
              <p className="mb-1 font-semibold text-slate-800 dark:text-slate-100">Inclus dans cette commande (non modifiable)</p>
              {modif.forfaits.map((f, i) => (
                <p key={i} className="flex justify-between gap-3"><span>{f.texte}</span><span className="tabular-nums">{formatFcfa(f.montant)}</span></p>
              ))}
            </div>
          )}
          {!modif && (mode === "EXISTANT" ? !!choisi : true) && (
            <div className="mt-4">
              <ForfaitsEditeur produits={produits} packDisponible={packDispo} pack={pack} onPack={setPack} quart={quart} onQuart={setQuart} />
            </div>
          )}
          <div className="mt-4 space-y-3">
            <CaseVenteDetail actif={detailActif} onChange={setDetailActif} />
            {detailActif && peutAntidater && !modif && remiseBureauPct > 0 && (
              <label className="flex cursor-pointer items-center gap-3 rounded-xl border border-slate-200 px-4 py-3 dark:border-slate-700">
                <input type="checkbox" checked={tarifBureau} onChange={(e) => setTarifBureau(e.target.checked)} className="h-5 w-5 rounded border-slate-300 accent-[#359980]" />
                <span>
                  <span className="block text-sm font-semibold text-slate-900 dark:text-slate-100">Tarif personnel du bureau</span>
                  <span className="block text-xs text-slate-500 dark:text-slate-400">
                    Remise de {remiseBureauPct} % sur le détail : sachet {Math.round(100 * (1 - remiseBureauPct / 100))} F, filet {Math.round(1000 * (1 - remiseBureauPct / 100)).toLocaleString("fr-FR")} F
                  </span>
                </span>
              </label>
            )}
            {detailActif &&
              produits.map((p) => (
                <QuantitesDetail
                  key={p.id}
                  nom={p.nom}
                  avecFilets={p.prixFilet !== null}
                  valeur={quantitesDetail[p.code] ?? { sachets: 0, filets: 0, cartons: 0 }}
                  onChange={(cle, v) => majDetail(p.code, cle, v)}
                  sousTotal={sousTotauxDetail.get(p.code) ?? 0}
                  prixSachet={Math.round(100 * (1 - remiseActive / 100))}
                  prixFilet={Math.round(1000 * (1 - remiseActive / 100))}
                />
              ))}
          </div>
        </Section>

        {!modif && (
          <Section titre="Échantillons">
            <ChampEchantillon produits={produits} valeur={echantillons} onChange={setEchantillons} />
          </Section>
        )}
      </div>

      <div className="space-y-4 lg:sticky lg:top-4 lg:self-start">
        <Section titre="Paiement">
          <div className="space-y-3">
            <BlocPaiement mode={modePaiement} onMode={setModePaiement} montant={totalCommande} acompte={acompte} onAcompte={setAcompte} libelle="Paiement prévu" />
          </div>
        </Section>

        <Section titre="Livraison et suivi">
          <div className="space-y-3">
            {peutAntidater && !modif && (
              <Etiquette texte="Date de la commande (antidatée)">
                <input type="date" className={champ} value={dateCmd} max={new Date().toLocaleDateString("en-CA", { timeZone: "Africa/Douala" })} onChange={(e) => setDateCmd(e.target.value)} />
                <span className="mt-1 block text-[11px] text-slate-500">
                  Vide = aujourd'hui. Une date passée : la commande et sa facture sont comptées à ce jour-là.
                </span>
              </Etiquette>
            )}
            <Etiquette texte="Date de livraison prévue">
              <input type="date" className={champ} value={livraison} onChange={(e) => setLivraison(e.target.value)} />
            </Etiquette>
            <Etiquette texte="Commercial concerné">
              <select className={champ} value={commercialId} onChange={(e) => setCommercialId(e.target.value)}>
                {!modif && <option value="">Choisir le commercial…</option>}
                <option value="BUREAU">Bureau (sans commercial)</option>
                {commerciaux.map((c) => (
                  <option key={c.id} value={c.id}>{c.prenom} {c.nom}</option>
                ))}
              </select>
            </Etiquette>
          </div>
        </Section>

        <section className="rounded-2xl bg-[#1e3a8a] p-5 text-white shadow-sm">
          <p className="text-xs font-semibold uppercase tracking-wide text-white/80">Total de la commande</p>
          <p className="mt-1 text-3xl font-bold tabular-nums">{formatFcfa(totalCommande)}</p>
          {aPrixNegocies && <p className="mt-1 text-xs font-medium text-white/80">Prix négociés de ce client appliqués.</p>}
          {erreur && <p className="mt-3 rounded-lg bg-white/15 px-3 py-2 text-sm">{erreur}</p>}
          <button
            type="submit"
            disabled={envoi}
            className="mt-4 w-full rounded-xl bg-white py-3 text-sm font-bold text-[#1e3a8a] disabled:opacity-60"
          >
            {envoi ? "Enregistrement…" : modif ? "Enregistrer les modifications" : "Enregistrer la commande"}
          </button>
          <Link href="/admin/commandes" className="mt-2 block text-center text-xs text-white/80 underline">
            Annuler
          </Link>
        </section>
      </div>
    </form>
  );
}
