import { readLoggedOutMarker } from "@/lib/api/wgw/logged-out-marker";
import { readBrowserOnline } from "@/lib/offline/core/browser-online";

const SESSION_DEBUG_RING_KEY = "wgw.api.session_debug";
const SESSION_DEBUG_RING_MAX = 20;

export function clearSessionDebugRing(): void {
  try {
    window.localStorage.removeItem(SESSION_DEBUG_RING_KEY);
  } catch {
    // Storage blocked: nothing was written either.
  }
}

export function appendSessionCleared(
  reason: string,
  online: boolean,
  hadRefreshExpiry: boolean,
): void {
  appendSessionDebugRecord({
    event: "wgw.session.cleared",
    reason,
    online,
    hadRefreshExpiry,
    timestamp: new Date().toISOString(),
  });
}

export function appendRefreshFailure(
  reason: string,
  details: { status?: number | null; message?: string | null; cleared?: boolean } = {},
): void {
  appendSessionDebugRecord({
    event: "wgw.refresh.failed",
    reason,
    status: details.status ?? null,
    message: details.message ?? null,
    cleared: details.cleared ?? false,
    online: readBrowserOnline(),
    timestamp: new Date().toISOString(),
  });
}

export function appendSessionDebugRecord(record: Record<string, unknown>): void {
  if (import.meta.env.DEV) {
    console.debug(record.event, record);
  }
  if (typeof window === "undefined" || typeof window.localStorage === "undefined") return;
  // Signed out: the ring was removed with the account data and stays removed.
  if (readLoggedOutMarker()) return;
  try {
    const raw = window.localStorage.getItem(SESSION_DEBUG_RING_KEY);
    const parsed = raw ? (JSON.parse(raw) as unknown[]) : [];
    const ring = Array.isArray(parsed) ? parsed.slice(-(SESSION_DEBUG_RING_MAX - 1)) : [];
    ring.push(record);
    window.localStorage.setItem(SESSION_DEBUG_RING_KEY, JSON.stringify(ring));
  } catch {
    // Ignore localStorage debug write failures.
  }
}

/** A logout step failed and the data it should have removed may still be present. */
export function appendLogoutStepFailure(step: string, error: unknown): void {
  appendSessionDebugRecord({
    event: "wgw.logout.step_failed",
    step,
    message: error instanceof Error ? error.message : "unknown",
    online: readBrowserOnline(),
    timestamp: new Date().toISOString(),
  });
}
