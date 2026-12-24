import { keepsNoOfflineCopy } from "@/lib/api/wgw/external-account";
import { readLoggedOutMarker } from "@/lib/api/wgw/logged-out-marker";
import { sharedDeviceSignedOut } from "@/lib/offline/core/shared-device-local-storage";

function offlineUsernameKey(domain: string): string {
  return `wgw.offline.${domain}.username`;
}

/** Persist the last known username for a domain so its cache can be found while offline. */
export function rememberOfflineUsername(domain: string, username: string): void {
  if (typeof window === "undefined" || keepsNoOfflineCopy() || sharedDeviceSignedOut()) return;
  try {
    window.localStorage.setItem(offlineUsernameKey(domain), username);
  } catch {
    // ignore
  }
}

export function readOfflineUsername(domain: string): string | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage.getItem(offlineUsernameKey(domain));
  } catch {
    return null;
  }
}

/**
 * `null` for an external account: it keeps no offline copy, so no domain gets an offline
 * account database for it (Epic #2840 chunk F). Otherwise the session username first.
 * The remembered account is used only when this device has not been explicitly
 * logged out, so a shared computer cannot reopen the previous user's cache after sign-out.
 */
export function resolveOfflineUsername(
  domain: string,
  sessionUsername: string | undefined,
): string | null {
  if (keepsNoOfflineCopy()) return null;
  const fromSession = sessionUsername?.trim();
  if (fromSession) return fromSession;
  if (readLoggedOutMarker()) return null;
  return readOfflineUsername(domain)?.trim() ?? null;
}
