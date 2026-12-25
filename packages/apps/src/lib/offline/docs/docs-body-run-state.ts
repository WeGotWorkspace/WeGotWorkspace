import { createContentRunQueue } from "@/lib/offline/core/content-run-queue";

/**
 * The Docs this tab's body sync will still fetch, so a Docs home row only shows
 * "syncing offline" for a Doc that is really on its way: never for one outside
 * the lean window, above the size limit, or already stored (see
 * {@link createContentRunQueue}).
 */
const queue = createContentRunQueue();

export const beginDocsBodyRun = queue.begin;
export const finishDocsBodyRunItem = queue.finishItem;
export const endDocsBodyRun = queue.end;
export const isDocsBodyQueued = queue.isQueued;
export const snapshotDocsBodyQueue = queue.snapshot;
export const subscribeDocsBodyRunState = queue.subscribe;
export const resetDocsBodyRunStateForTests = queue.reset;
