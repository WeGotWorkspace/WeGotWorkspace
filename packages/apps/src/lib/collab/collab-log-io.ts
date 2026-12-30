/**
 * The browser side of the collab update log (#2446, chunk B, phase 1).
 *
 * Phase 1 loads with `format=yjs_log` and saves every tick as a fold: the
 * whole state as the new base, under `If-Match` on the base tag, with the
 * text under `textMatch`. No document leaves `e0` and the log stays empty,
 * so old clients (`format=yjs`, full-state PUT) share every document with us.
 * Appends and compaction are later chunks.
 */

/** A new client names its epoch here; without it the server treats the request as an old client. */
export const COLLAB_EPOCH_HEADER = "X-Wgw-Collab-Epoch";
/** The genesis epoch: every document that existed before the log. */
export const GENESIS_EPOCH = "e0";

/**
 * Kill switch. `false` sends every browser back to the legacy load
 * (`format=yjs`) and full-state save in one change, should phase 1 misbehave.
 */
export const COLLAB_LOG_SAVES = true;

/**
 * Test flag: `localStorage["wgw.collab.legacySave"] = "1"` keeps this browser on the
 * legacy path, so an e2e can put an old and a new client in one room.
 */
export const COLLAB_LEGACY_SAVE_STORAGE_KEY = "wgw.collab.legacySave";

let testOverride: boolean | null = null;

/** Tests that pin one wire: `false` legacy, `true` log, `null` the default. */
export function setCollabLogSavesForTests(enabled: boolean | null): void {
  testOverride = enabled;
}

export function collabLogSavesEnabled(): boolean {
  if (testOverride !== null) return testOverride;
  if (!COLLAB_LOG_SAVES) return false;
  try {
    return globalThis.localStorage?.getItem(COLLAB_LEGACY_SAVE_STORAGE_KEY) !== "1";
  } catch {
    return true;
  }
}
