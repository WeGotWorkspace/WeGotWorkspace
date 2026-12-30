import { registerSW } from "virtual:pwa-register";
import { startServiceWorkerUpdates } from "@/lib/offline/core/sw-update";

/** Loaded on demand from main.tsx, so the update logic stays out of the entry chunk. */
export function registerServiceWorkerUpdates(): void {
  startServiceWorkerUpdates({
    win: window,
    registerSW,
    isLocalPreview: location.hostname === "localhost" || location.hostname === "127.0.0.1",
  });
}
