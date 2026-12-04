import { subscribeQueueSnapshot } from "@/lib/offline/core/queue-snapshot-subscription";
import { readBrowserOnline } from "@/lib/offline/core/browser-online";
import { onImportQueueChanged } from "@/lib/offline/import/import-events";
import type { OfflineImportJobRow } from "@/lib/offline/import/import-schema";
import { canRetryImportJob, readImportJobs } from "@/lib/offline/import/import-store";

export type ImportJobView = OfflineImportJobRow & { canRetry: boolean };

/** `paused_offline`: unfinished jobs wait for the device to come online. */
export type ImportQueueState = "idle" | "running" | "paused_offline";

export type ImportQueueSnapshot = {
  state: ImportQueueState;
  jobs: ImportJobView[];
};

export async function readImportQueueSnapshot(username: string): Promise<ImportQueueSnapshot> {
  const jobs = (await readImportJobs(username)).map((job) => ({
    ...job,
    canRetry: canRetryImportJob(job),
  }));
  const active = jobs.some(
    (job) => job.status === "queued" || job.status === "uploading" || job.status === "importing",
  );
  const state: ImportQueueState = !active
    ? "idle"
    : readBrowserOnline()
      ? "running"
      : "paused_offline";
  return { state, jobs };
}

/** Only one app's jobs: the Import item and view never list another app's. */
export function importJobsOfApp(snapshot: ImportQueueSnapshot, app: string): ImportJobView[] {
  return snapshot.jobs.filter((job) => job.app === app);
}

/**
 * Live snapshot of the account's import queue for the UI: once now, then on
 * every change in this tab or another, and when connectivity flips. Returns
 * the unsubscribe function.
 */
export function subscribeImportQueue(
  username: string,
  listener: (snapshot: ImportQueueSnapshot) => void,
): () => void {
  return subscribeQueueSnapshot({
    label: "import",
    read: () => readImportQueueSnapshot(username),
    onChanged: (onChange) => onImportQueueChanged(username, onChange),
    listener,
  });
}
