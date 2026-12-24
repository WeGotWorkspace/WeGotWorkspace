// The `?meetStats=` and `?meetClearEncodeCost` links for tuning builds. Kept apart
// from `meet-stats-beacon` so `meet-rtc-session` can import it statically: it must
// run when Meet's code loads, because the channel route drops query parameters it
// does not know before a call starts, while the beacon itself loads lazily.
import { FRAMES_CODEC_TUNING } from "@/lib/rtc/frames/frames-tuning";
import { meetTuningAllowed } from "@/meet-core/src/meet-visible-tiles";

export const MEET_STATS_BEACON_KEY = "wgw.dev.meetStatsBeacon";
export const MEET_STATS_BEACON_PARAM = "meetStats";

export type MeetStatsTarget = "console" | "memory" | `/${string}`;

function validTarget(raw: string | null | undefined): MeetStatsTarget | null {
  const value = raw?.trim() ?? "";
  if (value === "console" || value === "memory") return value;
  // Same origin only: a path, never a host.
  if (/^\/[A-Za-z0-9_\-/.]*$/.test(value) && !value.startsWith("//")) {
    return value as MeetStatsTarget;
  }
  return null;
}

/**
 * The beacon target for this browser, or null (off, or not a tuning build).
 * A `?meetStats=` query parameter is stored first, so a link turns it on.
 */
export function meetStatsBeaconTarget(
  options: {
    allowed?: boolean;
    search?: string;
    storage?: Pick<Storage, "getItem" | "setItem" | "removeItem">;
  } = {},
): MeetStatsTarget | null {
  if (!(options.allowed ?? meetTuningAllowed())) return null;
  try {
    const storage = options.storage ?? globalThis.localStorage;
    const search = options.search ?? globalThis.location?.search ?? "";
    const param = new URLSearchParams(search).get(MEET_STATS_BEACON_PARAM);
    if (param !== null) {
      const target = validTarget(param);
      if (target) storage?.setItem(MEET_STATS_BEACON_KEY, target);
      else storage?.removeItem(MEET_STATS_BEACON_KEY);
    }
    return validTarget(storage?.getItem(MEET_STATS_BEACON_KEY));
  } catch {
    return null;
  }
}

/** A link with `?meetClearEncodeCost` forgets this device's remembered frames encode cost. */
export const MEET_CLEAR_ENCODE_COST_PARAM = "meetClearEncodeCost";

/**
 * Tuning builds only: drop the frames cost gate's memory when the page was
 * opened with `?meetClearEncodeCost`, so a retry on a phone needs no Safari
 * settings. Returns whether it cleared.
 */
export function meetClearEncodeCostFromLink(
  options: {
    allowed?: boolean;
    search?: string;
    storage?: Pick<Storage, "removeItem">;
  } = {},
): boolean {
  if (!(options.allowed ?? meetTuningAllowed())) return false;
  try {
    const search = options.search ?? globalThis.location?.search ?? "";
    if (!new URLSearchParams(search).has(MEET_CLEAR_ENCODE_COST_PARAM)) return false;
    (options.storage ?? globalThis.localStorage)?.removeItem(FRAMES_CODEC_TUNING.costStorageKey);
    return true;
  } catch {
    return false;
  }
}

if (typeof window !== "undefined") {
  meetStatsBeaconTarget();
  meetClearEncodeCostFromLink();
}
