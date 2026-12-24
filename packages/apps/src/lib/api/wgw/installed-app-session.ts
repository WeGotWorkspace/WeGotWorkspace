import {
  wgwApiBaseUrl,
  wgwApplyMemberTokens,
  wgwHasAuthenticatedSession,
  wgwLiveApiEnabled,
} from "@/lib/api/wgw/http";
import { readLoggedOutMarker } from "@/lib/api/wgw/logged-out-marker";
import { readBrowserOnline } from "@/lib/offline/core/browser-online";

/** main.tsx waits for the fork before the first render, so a stalled connection must not hold it. */
const FORK_TIMEOUT_MS = 8_000;

let attempted = false;

/** True when the page runs as an installed web app (Home Screen, Dock, desktop PWA window). */
export function wgwRunsAsInstalledApp(): boolean {
  if (typeof window === "undefined") return false;
  if ((window.navigator as Navigator & { standalone?: boolean }).standalone === true) return true;
  return window.matchMedia?.("(display-mode: standalone)").matches === true;
}

/**
 * First start of an installed web app. iOS and macOS give it its own storage,
 * so the session in localStorage is gone, but they copy the browser's cookies
 * once, the refresh cookie included. `POST /auth/fork` trades that copy for a
 * session of the app's own, so the app opens signed in and the browser keeps
 * its session. Runs once, before the first render (main.tsx); false leaves
 * the usual redirect to the sign-in form.
 */
export async function wgwRestoreInstalledAppSession(): Promise<boolean> {
  if (!wgwLiveApiEnabled()) return false;
  if (wgwHasAuthenticatedSession()) return true;
  if (attempted) return false;
  if (!wgwRunsAsInstalledApp() || readLoggedOutMarker() || !readBrowserOnline()) return false;
  attempted = true;

  try {
    const res = await fetch(`${wgwApiBaseUrl()}/auth/fork`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
      credentials: "same-origin",
      signal: AbortSignal.timeout(FORK_TIMEOUT_MS),
    });
    if (!res.ok) return false;
    wgwApplyMemberTokens(await res.json());
    return wgwHasAuthenticatedSession();
  } catch {
    return false;
  }
}

export function resetInstalledAppSessionForTests(): void {
  attempted = false;
}
