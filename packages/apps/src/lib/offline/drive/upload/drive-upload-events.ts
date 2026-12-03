import { createQueueChangedEvents } from "@/lib/offline/core/queue-changed-events";

/** "The upload queue of this account changed" — in this tab and every other tab. */
const events = createQueueChangedEvents({
  channel: "wgw-drive-upload-queue",
  storageKey: "wgw.drive-upload-queue.changed",
});

export const notifyDriveUploadQueueChanged = events.notify;

/** Listen for queue changes from this tab and from other tabs. */
export const onDriveUploadQueueChanged = events.on;

/** Close channels so a test can simulate another tab. For unit tests only. */
export const resetDriveUploadEventsForTests = events.resetForTests;
