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
  let closed = false;
  let reading = false;
  let again = false;

  const refresh = async () => {
    if (closed) return;
    if (reading) {
      again = true;
      return;
    }
    reading = true;
    try {
      do {
        again = false;
        const snapshot = await readImportQueueSnapshot(username);
        if (!closed) listener(snapshot);
      } while (again && !closed);
    } catch (error) {
      console.warn("[import] queue read failed", error);
    } finally {
      reading = false;
    }
  };

  const stopChanges = onImportQueueChanged(username, () => void refresh());
  const onConnectivity = () => void refresh();
  if (typeof window !== "undefined") {
    window.addEventListener("online", onConnectivity);
    window.addEventListener("offline", onConnectivity);
  }
  void refresh();

  return () => {
    closed = true;
    stopChanges();
    if (typeof window !== "undefined") {
      window.removeEventListener("online", onConnectivity);
      window.removeEventListener("offline", onConnectivity);
    }
  };
}
