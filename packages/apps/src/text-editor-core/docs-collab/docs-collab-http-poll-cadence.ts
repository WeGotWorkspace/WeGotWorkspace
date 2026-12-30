import {
  YJS_HTTP_ACTIVE_WINDOW_MS,
  YJS_HTTP_IDLE_POLL_MS,
  YJS_HTTP_POLL_MS,
  type YjsHttpPollMode,
} from "./docs-collab-http-wire";

/**
 * Poll once every peer on the HTTP path is not going to link and the document
 * has been quiet for `YJS_HTTP_BACKOFF_AFTER_QUIET_MS` (#3259). A remote edit
 * after that arrives within this, then the poll is fast again.
 */
export const YJS_HTTP_SLOW_POLL_MS = 10_000;

/** How long without a local or remote edit before the idle poll backs off. */
export const YJS_HTTP_BACKOFF_AFTER_QUIET_MS = 120_000;

/** Failed dials of a pair before its fallback poll may back off. */
export const YJS_HTTP_BACKOFF_AFTER_FAILED_DIALS = 3;

/**
 * The mesh reports no failed dial for a pair that never linked, so the fallback
 * counts them itself: joining the HTTP path is the first (no link in time), and
 * every further window without a link is one more.
 */
export const YJS_HTTP_DIAL_WINDOW_MS = 10_000;

/** Failed dials of a peer that has been on the HTTP path this long. */
export function httpFallbackFailedDials(onHttpForMs: number): number {
  return 1 + Math.floor(Math.max(0, onHttpForMs) / YJS_HTTP_DIAL_WINDOW_MS);
}

export type HttpFallbackPollStep = {
  mode: YjsHttpPollMode;
  /** Epoch ms when the mode may change without a new event; null when it will not. */
  changesAt: number | null;
};

/**
 * The one place that decides how often the HTTP fallback polls.
 *
 * - no peer on the HTTP path: off;
 * - an edit, or a peer joining the path, in the last 30 s: fast (1 s);
 * - quiet: idle (2 s);
 * - quiet for 2 minutes and every peer on the path failed its dials: slow (10 s).
 *
 * `activeAt` is the last local or remote edit or join; `httpSince` holds, per
 * peer on the HTTP path, when it joined the path.
 */
export function httpFallbackPollStep(
  now: number,
  activeAt: number,
  httpSince: readonly number[],
): HttpFallbackPollStep {
  if (httpSince.length === 0) return { mode: "off", changesAt: null };
  const idleAt = activeAt + YJS_HTTP_ACTIVE_WINDOW_MS;
  if (now < idleAt) return { mode: "fast", changesAt: idleAt };
  const dialsFailedAt =
    Math.max(...httpSince) + (YJS_HTTP_BACKOFF_AFTER_FAILED_DIALS - 1) * YJS_HTTP_DIAL_WINDOW_MS;
  const slowAt = Math.max(activeAt + YJS_HTTP_BACKOFF_AFTER_QUIET_MS, dialsFailedAt);
  if (now < slowAt) return { mode: "idle", changesAt: slowAt };
  return { mode: "slow", changesAt: null };
}

/** Delay between polls for a mode; `off` has none. */
export function httpFallbackPollDelayMs(mode: Exclude<YjsHttpPollMode, "off">): number {
  if (mode === "fast") return YJS_HTTP_POLL_MS;
  if (mode === "idle") return YJS_HTTP_IDLE_POLL_MS;
  return YJS_HTTP_SLOW_POLL_MS;
}
