import {
  wgwApiBaseUrl,
  wgwFetch,
  wgwGuestSharePath,
  wgwIsGuestSession,
  wgwSignedInUsername,
} from "@/lib/api/wgw/http";
import {
  createTabSharedRead,
  registerTabReadForTests,
  TAB_READ_KEEP_MS,
} from "@/lib/api/wgw/tab-shared-read";
import { fetchJmapSession, JmapClient } from "@/lib/jmap-client/core/JmapClient";
import { JmapReadCache } from "@/lib/jmap-client/core/read-cache";
import type { JmapSession } from "@/lib/jmap-client/core/types";

const SESSION_URL = "/jmap/session";

/**
 * Safety net for the session, not the freshness rule: a new session state in
 * any JMAP answer drops it at once (RFC 8620 §2: the state changes when the
 * capabilities do). This bounds how long an account change nobody reported
 * (an upload limit) stays unseen in a tab that is open for hours.
 */
export const JMAP_SESSION_KEEP_MS = 60_000;

/** A URL from the session (absolute, or under the API base) as the path `wgwFetch` takes. */
export function toApiRelativePath(input: string): string {
  const base = wgwApiBaseUrl();
  const raw = String(input);
  if (raw.startsWith("/")) {
    return raw.startsWith(base) ? raw.slice(base.length) : raw;
  }
  const origin = typeof window !== "undefined" ? window.location.origin : "http://localhost";
  const url = new URL(raw, origin);
  const path = url.pathname + url.search;
  return path.startsWith(base) ? path.slice(base.length) : path;
}

/** Whose session this is: a member's username, or the guest's share. */
export function wgwSessionOwner(): string {
  return wgwIsGuestSession()
    ? `guest:${wgwGuestSharePath() ?? ""}`
    : `member:${wgwSignedInUsername() ?? ""}`;
}

const jmapFetch = (input: string, init?: RequestInit) =>
  wgwFetch(toApiRelativePath(input), init ?? {});

const sessionRead = createTabSharedRead<JmapSession>({
  load: () => fetchJmapSession(jmapFetch, SESSION_URL),
  identity: wgwSessionOwner,
  keepMs: JMAP_SESSION_KEEP_MS,
});

/** Identical `/get` and `/query` calls of one open; a write or a pushed state drops them sooner. */
const readCache = new JmapReadCache({ keepMs: TAB_READ_KEEP_MS });
registerTabReadForTests(readCache);

/** This tab's JMAP session: one GET however many apps and clients ask. */
export async function wgwJmapSession(): Promise<JmapSession> {
  // A copy: a client keeps the object it connected with.
  return structuredClone(await sessionRead.read());
}

/** The session changed (a new session state, or the account did): the next read asks again. */
export function invalidateWgwJmapSession(): void {
  sessionRead.invalidate();
}

/** Pushed states: drop the shared JMAP reads they may have made stale. */
export function applyPushToWgwJmapReads(changed: Record<string, Record<string, string>>): void {
  readCache.applyPush(changed);
}

/**
 * A JMAP client for the suite's API. Every client of a tab shares one session
 * read and one read cache; each keeps its own `/changes` states, so an inbound
 * adapter can still own a client of its own.
 */
export function createWgwJmapClient(): JmapClient {
  return new JmapClient({
    sessionUrl: SESSION_URL,
    fetch: jmapFetch,
    loadSession: wgwJmapSession,
    onSessionStateChange: invalidateWgwJmapSession,
    readCache,
  });
}
