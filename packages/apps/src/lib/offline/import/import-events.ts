import { createQueueChangedEvents } from "@/lib/offline/core/queue-changed-events";

/** "The import queue of this account changed" — in this tab and every other tab. */
const events = createQueueChangedEvents({
  channel: "wgw-import-queue",
  storageKey: "wgw.import-queue.changed",
});

export const notifyImportQueueChanged = events.notify;

/** Listen for queue changes from this tab and from other tabs. */
export const onImportQueueChanged = events.on;

/** Close channels so a test can simulate another tab. For unit tests only. */
export const resetImportEventsForTests = events.resetForTests;
