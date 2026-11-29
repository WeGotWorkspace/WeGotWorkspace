import {
  retryUntilDone,
  RETRY_UNTIL_DONE_BASE_MS,
  RETRY_UNTIL_DONE_MAX_MS,
} from "@/lib/offline/core/retry-until-done";
import {
  readDriveTreeFirstSyncDone,
  readDriveTreeLastPass,
} from "@/lib/offline/drive/drive-tree-sync";

/** A first sync that did not finish runs again after this, doubling up to the max (#2063 C3). */
export const FIRST_SYNC_RETRY_BASE_MS = RETRY_UNTIL_DONE_BASE_MS;
export const FIRST_SYNC_RETRY_MAX_MS = RETRY_UNTIL_DONE_MAX_MS;

/**
 * True once this device finished a pass: the tree walk, or on a server without
 * the keyset the per-folder crawl. The crawl leaves `firstSyncDone` unset (a
 * keyset server still walks later) but its rows are what that server offers.
 */
export async function readDriveFirstPassDone(username: string): Promise<boolean> {
  const [firstSyncDone, lastPass] = await Promise.all([
    readDriveTreeFirstSyncDone(username),
    readDriveTreeLastPass(username),
  ]);
  // Only a crawl counts without `firstSyncDone`: a walk writes last pass "tree"
  // just before it, so "tree" alone is a walk cut off between the two writes.
  return firstSyncDone || lastPass === "crawl";
}

/**
 * Runs `sync` now and, while the first sync on this device has not finished,
 * again with a backoff while online. Until then every Drive view waits on it
 * (full-pane loading), so a failed or cut-off pass must not wait for a reload.
 * After the first sync only app open, reconnect and pushes sync, as before.
 * Stops when `signal` aborts or `isCurrent` turns false (a newer trigger owns
 * the retries). Returns a function that cancels the pending retry.
 */
export function syncUntilFirstSyncDone(
  username: string,
  sync: () => Promise<unknown>,
  options: { signal: AbortSignal; isCurrent: () => boolean },
): () => void {
  return retryUntilDone({
    run: sync,
    done: () => readDriveFirstPassDone(username).catch(() => true),
    signal: options.signal,
    isCurrent: options.isCurrent,
  }).cancel;
}
