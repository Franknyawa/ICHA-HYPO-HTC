"use client";

import { useEffect } from "react";
import { fetchAvecDelai } from "@/lib/utils/fetch-delai";
import { quitterSessionExpiree } from "@/lib/offline/session-locale";

/**
 * Surveille la session de l'application terrain. Dès que le serveur répond « non authentifié » (session expirée,
 * révoquée, compte désactivé), l'appli vide les données locales du compte et ouvre la page de connexion, au lieu
 * de laisser un formulaire affiché qui échouera à l'envoi. Une absence de réseau n'est jamais prise pour une expiration.
 * Utilisé dans l'espace terrain ET dans l'admin. En plus du contrôle régulier, tout appel `/api/*` qui reçoit un 401
 * (hors connexion / changement de mot de passe) déclenche la même sortie : une page restée ouverte, ou servie depuis
 * la copie enregistrée, ne reste donc jamais affichée comme si la session était active.
 */
export function SessionGuard() {
  useEffect(() => {
    let arrete = false;
    const fetchOrigine = window.fetch;
    const surveille: typeof window.fetch = async (input, init) => {
      const res = await fetchOrigine.call(window, input, init);
      if (res.status === 401 && !arrete) {
        try {
          const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, window.location.origin);
          if (url.origin === window.location.origin && url.pathname.startsWith("/api/") && !url.pathname.startsWith("/api/auth/")) {
            void quitterSessionExpiree();
          }
        } catch {
          /* URL illisible : on ne conclut rien */
        }
      }
      return res;
    };
    window.fetch = surveille;

    async function verifier() {
      if (arrete || !navigator.onLine) return;
      try {
        const res = await fetchAvecDelai("/api/me", { cache: "no-store" }, 10_000);
        if (res.status === 401 && !arrete) await quitterSessionExpiree();
      } catch {
        /* réseau coupé ou lent : on ne conclut rien */
      }
    }

    const visible = () => {
      if (document.visibilityState === "visible") verifier();
    };
    verifier();
    document.addEventListener("visibilitychange", visible);
    window.addEventListener("online", verifier);
    window.addEventListener("pageshow", verifier);
    const minuteur = setInterval(verifier, 60_000);
    return () => {
      arrete = true;
      if (window.fetch === surveille) window.fetch = fetchOrigine;
      document.removeEventListener("visibilitychange", visible);
      window.removeEventListener("online", verifier);
      window.removeEventListener("pageshow", verifier);
      clearInterval(minuteur);
    };
  }, []);

  return null;
}
