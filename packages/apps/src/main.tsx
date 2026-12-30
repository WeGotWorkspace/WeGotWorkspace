// First: modules below may call crypto.randomUUID, which plain http lacks (#1526).
import "@/lib/random-uuid-polyfill";
import "@/provide-collab-content-codec";
import { installErrorDiagnostics } from "@/lib/diagnostics/error-diagnostics-recorder";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { shouldRegisterServiceWorker } from "@/lib/offline/core/should-register-service-worker";
import { rememberLaunchPath } from "@/lib/notifications/push-scope";
import { wgwRestoreInstalledAppSession } from "@/lib/api/wgw/installed-app-session";
import { syncDocumentTheme } from "@/lib/theme-preference";
import { WeGotWorkspaceApp } from "@/wegotworkspace/src/wegotworkspace-app";
import "@/styles.css";

// Keep unexpected errors on this device for Settings → Diagnostics (#2204). Nothing is sent.
installErrorDiagnostics(window);
syncDocumentTheme();
// Before any route redirect: the window's launch path says which installed app this is.
rememberLaunchPath(`${location.pathname}${location.search}`);

if (
  "serviceWorker" in navigator &&
  shouldRegisterServiceWorker({
    prod: import.meta.env.PROD,
    hostname: location.hostname,
  })
) {
  // Never reloads a page in a call; see sw-update.ts.
  void import("@/lib/offline/core/sw-update-register").then(({ registerServiceWorkerUpdates }) =>
    registerServiceWorkerUpdates(),
  );
  // Shell first (#3275): once the page has settled, the worker fetches every other
  // app's code in the background, so each app opens offline later. Loaded on demand,
  // like the update logic, to keep it out of the entry chunk.
  void import("@/lib/offline/core/sw-shell-fill-message").then(
    ({ loadedAssetUrls, startShellFillNudges }) =>
      startShellFillNudges(navigator.serviceWorker, window, () =>
        loadedAssetUrls(performance.getEntriesByType("resource"), location.origin),
      ),
  );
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
