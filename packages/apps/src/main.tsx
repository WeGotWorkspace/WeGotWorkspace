// First: modules below may call crypto.randomUUID, which plain http lacks (#1526).
import "@/lib/random-uuid-polyfill";
import "@/provide-collab-content-codec";
import { installErrorDiagnostics } from "@/lib/diagnostics/error-diagnostics-recorder";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { shouldRegisterServiceWorker } from "@/lib/offline/core/should-register-service-worker";
import { rememberLaunchPath } from "@/lib/notifications/push-scope";
import { loadedAssetUrls, startShellFillNudges } from "@/lib/offline/core/sw-shell-fill-message";
import { wgwRestoreInstalledAppSession } from "@/lib/api/wgw/installed-app-session";
import { syncDocumentTheme } from "@/lib/theme-preference";
import { WeGotWorkspaceApp } from "@/wegotworkspace/src/wegotworkspace-app";
import "@/styles.css";

// Keep unexpected errors on this device for Settings → Diagnostics (#2204). Nothing is sent.
installErrorDiagnostics(window);
syncDocumentTheme();
// Before any route redirect: the window's launch path says which installed app this is.
rememberLaunchPath(`${location.pathname}${location.search}`);

const SW_REFRESHING_KEY = "wgw-sw-refreshing";

if (
  "serviceWorker" in navigator &&
  shouldRegisterServiceWorker({
    prod: import.meta.env.PROD,
    hostname: location.hostname,
  })
) {
  void import("virtual:pwa-register").then(({ registerSW }) => {
    const isLocalPreview = location.hostname === "localhost" || location.hostname === "127.0.0.1";

    // Clear anti-loop flag after settle so a later deploy can refresh again.
    try {
      if (sessionStorage.getItem(SW_REFRESHING_KEY) === "1") {
        window.setTimeout(() => {
          try {
            sessionStorage.removeItem(SW_REFRESHING_KEY);
          } catch {
            // ignore
          }
        }, 10_000);
      }
    } catch {
      // ignore
    }

    const updateSW = registerSW({
      immediate: true,
      /** Local preview: never auto-reload when a new worker activates (avoids reload loops). */
      onNeedReload() {
        if (!isLocalPreview) {
          window.location.reload();
        }
      },
      /**
       * Activate the waiting worker once. Reloading alone never skipWaiting()s, so
       * production used to loop. sessionStorage blocks DevTools "Update on reload" spins.
       */
      onNeedRefresh() {
        if (isLocalPreview) return;
        try {
          if (sessionStorage.getItem(SW_REFRESHING_KEY) === "1") {
            return;
          }
          sessionStorage.setItem(SW_REFRESHING_KEY, "1");
        } catch {
          // storage unavailable — still attempt one activation
        }
        void updateSW(true);
      },
    });
    // Shell first (#3275): once the page has settled, the worker fetches every
    // other app's code in the background, so each app opens offline later.
    startShellFillNudges(navigator.serviceWorker, window, () =>
      loadedAssetUrls(performance.getEntriesByType("resource"), location.origin),
    );
  });
}

const rootElement = document.getElementById("root");
if (!rootElement) {
  throw new Error("Missing #root element");
}

const root = rootElement;
// A freshly installed web app has no session in its own storage yet. Restore it
// before the first render, so no route loads data signed out (a browser tab
// returns at once).
void wgwRestoreInstalledAppSession().finally(() => {
  createRoot(root).render(
    <StrictMode>
      <WeGotWorkspaceApp />
    </StrictMode>,
  );
});
