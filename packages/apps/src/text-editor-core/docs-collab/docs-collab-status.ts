import { isServerUnreachableError } from "@/lib/offline/core/browser-online";

export const TRANSIENT_DOC_STATUS_DISMISS_MS = 4000;

export const DOC_STATUS_LOADING_DOCUMENT = "Loading document…";
export const DOC_STATUS_CONNECTING = "Connecting to collaborators…";
export const DOC_STATUS_LOADED_SHARED_DOCUMENT = "Loaded shared document";
export const DOC_STATUS_RESTORED_WORKING_VERSION = "Restored working version";
export const DOC_STATUS_NOTE_TOO_LARGE = "This note is too large to save.";
/** A 404: the document was deleted, or the caller lost read access (both answer the same). */
export const DOC_STATUS_DOCUMENT_GONE =
  "This document is no longer available. Your local copy is still here.";
export const DOC_STATUS_ACCESS_LOST = "You no longer have access to save this document.";
export const DOC_STATUS_NOTE_ARCHIVED =
  "This note was archived elsewhere. Your change was not saved.";
/** The snapshot state is unknown, so the document is deliberately left unseeded. */
export const DOC_STATUS_SNAPSHOT_UNAVAILABLE = "Could not load the shared copy. Retrying…";

const TRANSIENT_DOC_STATUS_MESSAGES = new Set<string>([
  DOC_STATUS_LOADED_SHARED_DOCUMENT,
  DOC_STATUS_RESTORED_WORKING_VERSION,
]);

/**
 * Transient statuses are one-off confirmations safe to auto-dismiss. Everything
 * else (connection/sync state, errors) is persistent and must stay until the
 * state itself changes.
 */
export function isTransientDocStatus(status: string): boolean {
  if (!status) return false;
  return TRANSIENT_DOC_STATUS_MESSAGES.has(status);
}

/** Save/persist failures that should toast, not stick in footer chrome. */
export function isSaveFailureDocStatus(status: string): boolean {
  if (!status) return false;
  return status.startsWith("Save failed:") || status === DOC_STATUS_NOTE_TOO_LARGE;
}

/**
 * Ephemeral messages shown via toast (not footer `end` / DocsDocStatus).
 * Connection states (offline, reconnecting, …) stay eligible for chrome.
 */
export function isToastDocStatus(status: string): boolean {
  return isTransientDocStatus(status) || isSaveFailureDocStatus(status);
}

/**
 * The footer status after joining collaborators failed. A network failure
 * (offline, or the server out of reach) is not news: the connection indicator
 * already says so, and edits are kept locally. So it only clears the
 * "Connecting…" line instead of showing the raw "Failed to fetch" (#1563).
 * Any other error is shown as it is.
 */
export function docStatusAfterJoinFailure(previous: string, error: unknown): string {
  if (isServerUnreachableError(error)) return previous === DOC_STATUS_CONNECTING ? "" : previous;
  return error instanceof Error ? error.message : String(error);
}
