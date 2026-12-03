import type { DriveUploadChunkState } from "@/lib/offline/drive/upload/drive-upload-schema";

/**
 * `queued`: waits for the importer. `uploading`: the source file goes to the
 * server. `importing`: server steps (or browser steps) run. `done`: every
 * item has a result. `failed`: stopped with `error`; *Retry* resumes.
 */
export type ImportJobStatus = "queued" | "uploading" | "importing" | "done" | "failed";

/**
 * `server`: the file goes up once and the server imports it in steps (vCard,
 * ICS). `client`: one browser step per item (Notes). The queue core knows
 * only these two shapes; what a kind is and where it writes is data.
 */
export type ImportStepShape = "server" | "client";

/** Per-item results of a job. Every item ends in exactly one of them. */
export type ImportCounts = {
  imported: number;
  alreadyThere: number;
  tooLarge: number;
  failed: number;
};

export const EMPTY_IMPORT_COUNTS: ImportCounts = {
  imported: 0,
  alreadyThere: 0,
  tooLarge: 0,
  failed: 0,
};

/** Why an item or a whole job did not import; the first few are kept for the view. */
export type ImportItemError = { index?: number; label?: string; message: string };

export type ImportErrorCode =
  | "no_items"
  | "too_large"
  | "forbidden"
  | "target_missing"
  | "auth"
  | "quota"
  | "server_full"
  | "insecure_context"
  | "job_expired"
  | "no_local_copy"
  | "unknown_kind"
  | "permanent";

export type ImportJobError = { code: ImportErrorCode; message: string };

/** The collection the items go into; `label` is for the view only. */
export type ImportTarget = { collectionId: string; label?: string };

export type OfflineImportJobRow = {
  id: string;
  /** The app that started it ("contacts", "calendar", "tasks", "notes", later others). */
  app: string;
  /** What the file is ("vcard", "ics-events", "ics-tasks", "markdown-notes", …). */
  kind: string;
  shape: ImportStepShape;
  target: ImportTarget;
  /** Name shown in the view: the file, or the first file of a multi-file job. */
  fileName: string;
  /** Bytes of the source (all files of a `client` job together). */
  size: number;
  mimeType: string;
  status: ImportJobStatus;
  createdAt: number;
  updatedAt: number;
  /** Items the job will process, once known (server index, or the file count). */
  total?: number;
  /** Items finished. The server cursor is the truth for `server` jobs; this mirrors it. */
  cursor: number;
  counts: ImportCounts;
  /** First few errors, kept small on purpose. */
  firstErrors: ImportItemError[];
  /** Files of a `client` job (the Blob of item `i` is `<id>:<i>`); 1 for a `server` job. */
  fileCount: number;
  /** The file Blob is on this device (until the job finishes or fails for good). */
  localCopy: boolean;
  /** Source upload progress (Drive's chunked state), `server` jobs. */
  chunk?: DriveUploadChunkState;
  bytesDone: number;
  /** Set once the upload finished. */
  blobId?: string;
  /** Set once `Import/set` created the job on the server. */
  serverJobId?: string;
  /** Free-form data a kind keeps for its own steps (JSON-safe), `client` jobs. */
  payload?: unknown;
  error?: ImportJobError;
  /** Hiccups in a row, for the backoff. Reset by progress. */
  transientFailures: number;
  /** Not before this time (ms epoch). */
  retryAt?: number;
  /** Set when the Blob did not fit on the device: only the tab with this id has the file. */
  memoryOwner?: string;
};

export type OfflineImportBlobRow = {
  /** `<jobId>:<index>`. */
  id: string;
  jobId: string;
  /** The file's own name (a `client` job processes files one by one). */
  name: string;
  blob: Blob;
};

export const IMPORT_MAX_FIRST_ERRORS = 10;

/** A failed job can be retried while its file is still around. */
export function canRetryImportJob(job: OfflineImportJobRow): boolean {
  if (job.status !== "failed") return false;
  if (job.error?.code === "no_local_copy" || job.error?.code === "unknown_kind") return false;
  if (job.shape === "client" && job.cursor >= job.fileCount) return false;
  // The server forgot the job: only the device's own copy can start it again.
  if (job.error?.code === "job_expired") return job.localCopy;
  return job.localCopy || Boolean(job.serverJobId);
}

/**
 * Waiting or running, or failed but still retryable: what the sidebar item
 * counts and the sign-out confirm warns about.
 */
export function isUnfinishedImportJob(job: OfflineImportJobRow): boolean {
  return job.status !== "done" && (job.status !== "failed" || canRetryImportJob(job));
}

export function importBlobId(jobId: string, index: number): string {
  return `${jobId}:${index}`;
}
