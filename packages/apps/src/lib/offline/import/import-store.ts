import { offlineAccountKeyFromUsername, offlineDbForAccount } from "@/lib/offline/core/offline-db";
import { isQuotaExceededError } from "@/lib/offline/drive/upload/drive-upload-device-storage";
import {
  forgetUploadInMemory,
  keepUploadInMemory,
  uploadFromMemory,
  uploadMemoryTabId,
} from "@/lib/offline/drive/upload/drive-upload-memory";
import { notifyImportQueueChanged } from "@/lib/offline/import/import-events";
import { importKindDefinition } from "@/lib/offline/import/import-kinds";
import {
  EMPTY_IMPORT_COUNTS,
  IMPORT_MAX_FIRST_ERRORS,
  importBlobId,
  importBlobsTable,
  importJobsTable,
  type ImportCounts,
  type ImportItemError,
  type ImportJobError,
  canRetryImportJob,
  isUnfinishedImportJob,
  type ImportTarget,
  type OfflineImportJobRow,
} from "@/lib/offline/import/import-schema";

export { canRetryImportJob, isUnfinishedImportJob };

function tables(username: string) {
  const db = offlineDbForAccount(offlineAccountKeyFromUsername(username));
  return { db, jobs: importJobsTable(db), blobs: importBlobsTable(db) };
}

export type EnqueueImportInput = {
  /** The app that starts it; the queue only stores it, so a view can filter. */
  app: string;
  /** A registered kind (`import-kinds.ts`). It decides the step shape. */
  kind: string;
  target: ImportTarget;
  /** One file for a `server` kind; one or more for a `client` kind. */
  files: File[];
  /** JSON-safe data the kind's steps read back (`client` kinds). */
  payload?: unknown;
};

export class ImportEnqueueError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ImportEnqueueError";
  }
}

/**
 * Stores a job and its file Blobs, `queued`, then wakes the importers. Works
 * offline: the importer starts it on `online`. A Blob the device has no room
 * for stays in this tab's memory and the job says so (`localCopy: false`).
 */
export async function enqueueImportJob(
  username: string,
  input: EnqueueImportInput,
): Promise<string> {
  const definition = importKindDefinition(input.kind);
  if (!definition) throw new ImportEnqueueError(`Unknown import kind "${input.kind}".`);
  if (input.files.length === 0) throw new ImportEnqueueError("Nothing to import.");
  if (definition.shape === "server" && input.files.length !== 1) {
    throw new ImportEnqueueError(`A "${input.kind}" import takes one file.`);
  }
  const { jobs, blobs } = tables(username);
  const id = crypto.randomUUID();
  const now = Date.now();
  let localCopy = true;
  for (const [index, file] of input.files.entries()) {
    try {
      await blobs.put({ id: importBlobId(id, index), jobId: id, name: file.name, blob: file });
    } catch (error) {
      if (!isQuotaExceededError(error)) throw error;
      localCopy = false;
      break;
    }
  }
  if (!localCopy) {
    await blobs.where("jobId").equals(id).delete();
    for (const [index, file] of input.files.entries()) {
      keepUploadInMemory(importBlobId(id, index), file);
    }
  }
  const first = input.files[0]!;
  await jobs.put({
    id,
    app: input.app,
    kind: input.kind,
    shape: definition.shape,
    target: input.target,
    fileName: first.name,
    size: input.files.reduce((sum, file) => sum + file.size, 0),
    mimeType: first.type || "application/octet-stream",
    status: "queued",
    createdAt: now,
    updatedAt: now,
    cursor: 0,
    counts: { ...EMPTY_IMPORT_COUNTS },
    firstErrors: [],
    fileCount: input.files.length,
    localCopy,
    bytesDone: 0,
    transientFailures: 0,
    ...(input.payload !== undefined ? { payload: input.payload } : {}),
    ...(localCopy ? {} : { memoryOwner: uploadMemoryTabId() }),
  });
  notifyImportQueueChanged(username);
  return id;
}

export async function readImportJobs(username: string): Promise<OfflineImportJobRow[]> {
  const rows = await tables(username).jobs.toArray();
  return rows.sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));
}

export async function readImportJob(
  username: string,
  id: string,
): Promise<OfflineImportJobRow | undefined> {
  return tables(username).jobs.get(id);
}

/** Jobs an importer may work on, oldest first: waiting, or left running by a tab that is gone. */
export async function listStartableImportJobs(
  username: string,
  now = Date.now(),
): Promise<OfflineImportJobRow[]> {
  return (await readImportJobs(username)).filter(
    (job) =>
      (job.status === "queued" || job.status === "uploading" || job.status === "importing") &&
      (job.retryAt ?? 0) <= now,
  );
}

/** The soonest time a waiting job is due, or null when none waits. */
export async function nextImportRetryAt(username: string, now: number): Promise<number | null> {
  let due: number | null = null;
  for (const job of await readImportJobs(username)) {
    if (job.status === "failed" || job.status === "done") continue;
    if (job.retryAt === undefined || job.retryAt <= now) continue;
    due = due === null ? job.retryAt : Math.min(due, job.retryAt);
  }
  return due;
}

export type ImportJobPatch = Partial<
  Omit<OfflineImportJobRow, "id" | "app" | "kind" | "shape" | "createdAt">
> & { clearRetryAt?: boolean; clearError?: boolean };

/** Updates one row in one transaction; a finished job is left alone. Returns the new row. */
export async function patchImportJob(
  username: string,
  id: string,
  patch: ImportJobPatch,
  options: { notify?: boolean } = {},
): Promise<OfflineImportJobRow | undefined> {
  const { db, jobs } = tables(username);
  const { clearRetryAt, clearError, ...fields } = patch;
  const next = await db.transaction("rw", jobs, async () => {
    const row = await jobs.get(id);
    if (!row || row.status === "done") return undefined;
    const merged: OfflineImportJobRow = { ...row, ...fields, updatedAt: Date.now() };
    if (clearRetryAt) delete merged.retryAt;
    if (clearError) delete merged.error;
    await jobs.put(merged);
    return merged;
  });
  if (next && options.notify !== false) notifyImportQueueChanged(username);
  return next;
}

/** Folds a server or step result into the counts, keeping only the first few errors. */
export function mergeFirstErrors(
  current: readonly ImportItemError[],
  more: readonly ImportItemError[],
): ImportItemError[] {
  const merged = [...current];
  for (const error of more) {
    if (merged.length >= IMPORT_MAX_FIRST_ERRORS) break;
    if (!merged.some((each) => each.index === error.index && each.message === error.message)) {
      merged.push(error);
    }
  }
  return merged;
}

export function addImportCounts(a: ImportCounts, b: Partial<ImportCounts>): ImportCounts {
  return {
    imported: a.imported + (b.imported ?? 0),
    alreadyThere: a.alreadyThere + (b.alreadyThere ?? 0),
    tooLarge: a.tooLarge + (b.tooLarge ?? 0),
    failed: a.failed + (b.failed ?? 0),
  };
}

/** The file of item `index`: from the device, or from this tab's memory. */
export async function readImportFile(
  username: string,
  job: OfflineImportJobRow,
  index: number,
): Promise<{ blob: Blob; name: string } | null> {
  const key = importBlobId(job.id, index);
  if (job.localCopy) {
    const row = await tables(username).blobs.get(key);
    return row ? { blob: row.blob, name: row.name } : null;
  }
  const file = uploadFromMemory(key);
  return file ? { blob: file, name: file.name } : null;
}

/** Drops a job's Blobs (the job finished or failed for good); the row stays for the view. */
export async function releaseImportFiles(username: string, job: OfflineImportJobRow) {
  await tables(username).blobs.where("jobId").equals(job.id).delete();
  for (let index = 0; index < job.fileCount; index++) {
    forgetUploadInMemory(importBlobId(job.id, index));
  }
}

export async function completeImportJob(username: string, job: OfflineImportJobRow) {
  await patchImportJob(username, job.id, {
    status: "done",
    localCopy: false,
    transientFailures: 0,
    clearRetryAt: true,
    clearError: true,
  });
  await releaseImportFiles(username, job);
  notifyImportQueueChanged(username);
}

export async function failImportJob(
  username: string,
  job: OfflineImportJobRow,
  error: ImportJobError,
  options: { keepFiles?: boolean } = {},
): Promise<void> {
  await patchImportJob(username, job.id, {
    status: "failed",
    error,
    transientFailures: 0,
    clearRetryAt: true,
    // A job that let go of its file has nothing left to retry from.
    ...(options.keepFiles ? {} : { localCopy: false }),
  });
  if (!options.keepFiles) await releaseImportFiles(username, job);
}

/** Back to `queued` after a hiccup; `countFailure` feeds the backoff. */
export async function requeueImportJob(
  username: string,
  job: OfflineImportJobRow,
  options: { countFailure: boolean; retryAt?: number },
): Promise<void> {
  await patchImportJob(username, job.id, {
    status: "queued",
    transientFailures: job.transientFailures + (options.countFailure ? 1 : 0),
    ...(options.retryAt !== undefined ? { retryAt: options.retryAt } : { clearRetryAt: true }),
  });
}

/**
 * *Retry* on a failed job: back to `queued`. A job the server forgot or
 * whose blob expired starts again from the upload, from the Blob the device
 * kept; the server counts what it already imported as already there.
 */
export async function retryImportJob(username: string, id: string): Promise<boolean> {
  const job = await readImportJob(username, id);
  if (!job || job.status !== "failed" || !canRetryImportJob(job)) return false;
  const restart = job.error?.code === "job_expired";
  await patchImportJob(username, id, {
    status: "queued",
    clearError: true,
    clearRetryAt: true,
    transientFailures: 0,
    ...(restart && job.shape === "server"
      ? {
          counts: { ...EMPTY_IMPORT_COUNTS },
          firstErrors: [],
          cursor: 0,
          bytesDone: 0,
          chunk: undefined,
          blobId: undefined,
          serverJobId: undefined,
          total: undefined,
        }
      : {}),
  });
  return true;
}

/** Removes a job and its Blobs (the user dismissed it, or left the view). */
export async function removeImportJob(username: string, id: string): Promise<void> {
  const { jobs } = tables(username);
  const job = await jobs.get(id);
  if (!job) return;
  await releaseImportFiles(username, job);
  await jobs.delete(id);
  notifyImportQueueChanged(username);
}

/** Clears finished (`done` or `failed`) jobs, of one app or of all. */
export async function clearFinishedImportJobs(username: string, app?: string): Promise<number> {
  let cleared = 0;
  for (const job of await readImportJobs(username)) {
    if (job.status !== "done" && job.status !== "failed") continue;
    if (app !== undefined && job.app !== app) continue;
    await removeImportJob(username, job.id);
    cleared += 1;
  }
  return cleared;
}

/**
 * Jobs that have not finished yet, of one app or all (the sidebar item and
 * the sign-out confirm): waiting or running, or failed but still retryable.
 */
export async function countUnfinishedImportJobs(username: string, app?: string): Promise<number> {
  return (await readImportJobs(username)).filter(
    (job) => isUnfinishedImportJob(job) && (!app || job.app === app),
  ).length;
}
