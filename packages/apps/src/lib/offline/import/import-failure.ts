import { isRateLimitedError } from "@/lib/offline/core/background-sync-pacer";
import { ImportClientError } from "@/lib/offline/import/import-client";
import type { ImportErrorCode, ImportJobError } from "@/lib/offline/import/import-schema";
import { classifyDriveUploadFailure } from "@/lib/offline/drive/upload/drive-upload-failure";

/** The same three outcomes as Drive's uploader, for one attempt of an import. */
export type ImportFailure =
  | { kind: "fail"; error: ImportJobError }
  | { kind: "transient"; message: string }
  | { kind: "network" };

const REFUSALS: Record<ImportClientError["reason"], ImportJobError> = {
  no_items: { code: "no_items", message: "This file has nothing to import." },
  too_large: { code: "too_large", message: "This file is too large to import." },
  forbidden: { code: "forbidden", message: "You can no longer add items to this collection." },
  target_missing: {
    code: "target_missing",
    message: "The collection this file was going to no longer exists.",
  },
  job_not_found: {
    code: "job_expired",
    message: "The server no longer has this import. Upload it again.",
  },
  blob_not_found: {
    code: "job_expired",
    message: "The uploaded file expired on the server. Upload it again.",
  },
  unsupported_kind: {
    code: "permanent",
    message: "This server cannot import this kind of file.",
  },
};

const DRIVE_CODES: Partial<Record<string, ImportErrorCode>> = {
  insecure_context: "insecure_context",
  too_large: "too_large",
  server_full: "server_full",
  quota: "quota",
  auth: "auth",
  forbidden: "forbidden",
  target_missing: "target_missing",
};

/**
 * What the importer does with one failed attempt (upload, `Import/set`, or a
 * step). The server's named refusals come first; transport failures share
 * Drive's classification (offline, 5xx, 429, sign-in, full disk).
 */
export function classifyImportFailure(error: unknown): ImportFailure {
  if (error instanceof ImportClientError) return { kind: "fail", error: REFUSALS[error.reason] };
  if (isRateLimitedError(error)) {
    return { kind: "transient", message: "The server asked to slow down." };
  }
  const drive = classifyDriveUploadFailure(error);
  if (drive.kind !== "fail") return drive;
  const code = DRIVE_CODES[drive.error.code] ?? "permanent";
  return { kind: "fail", error: { code, message: drive.error.message } };
}

/** Failures after which the device's copy of the file is no use any more. */
const FINAL_CODES: ReadonlySet<ImportErrorCode> = new Set([
  "no_items",
  "too_large",
  "insecure_context",
  "no_local_copy",
  "unknown_kind",
]);

export function keepsImportFiles(code: ImportErrorCode): boolean {
  return !FINAL_CODES.has(code);
}
