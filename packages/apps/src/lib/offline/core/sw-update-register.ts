import { registerSW } from "virtual:pwa-register";
import { startServiceWorkerUpdates } from "@/lib/offline/core/sw-update";
import { loadedAssetUrls, startShellFillNudges } from "@/lib/offline/core/sw-shell-fill-message";

/**
 * Loaded on demand from main.tsx, so the update logic and the shell fill nudges
 * stay out of the entry chunk, in one lazy chunk.
 */
export function registerServiceWorkerUpdates(): void {
  startServiceWorkerUpdates({
    win: window,
    registerSW,
    isLocalPreview: location.hostname === "localhost" || location.hostname === "127.0.0.1",
  });
  // Shell first (#3275): the worker fetches every other app's code in the
  // background, so each app opens offline later.
  startShellFillNudges(navigator.serviceWorker, window, () =>
    loadedAssetUrls(performance.getEntriesByType("resource"), location.origin),
  );
}
