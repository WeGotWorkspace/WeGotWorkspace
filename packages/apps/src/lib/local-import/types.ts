/**
 * The format-agnostic seams of a local-first import (Epic #2388).
 * A domain (Contacts, Notes, Tasks, Calendar) declares only the four things
 * below; everything else (record, writer, pacing, status) is shared.
 *
 *  (a) parse:   file text -> local items       (per format, runs in a worker)
 *  (b) writer:  `commitChunk` (this folder)    (one transaction per chunk)
 *  (c) sync:    one batched outbox op per domain over its JMAP `.../set`
 *  (d) status:  `ImportStatusChip` + a "Not synced yet" filter the app declares
 */

/** The one active import of a domain, kept as a meta row so reloads and other tabs see it. */
export type LocalImportRecord = {
  id: string;
  fileName: string;
  /** Address book, notebook, task list or calendar the objects land in. */
  containerId: string;
  /**
   * saving: parsing + writing to this device; syncing: sending; done: nothing left to send AND the
   * numbers add up (see `report.ts`); incomplete: nothing left to send but they do not add up.
   */
  phase: "saving" | "syncing" | "done" | "incomplete";
  /** Everything found in the file: cards, unreadable pieces and empty cards. */
  total: number;
  saved: number;
  /** UID already on this device (or twice in the file). */
  skipped: number;
  /** Not readable or not convertible on this device: kept as a visible error object with its source text. */
  failedLocal: number;
  /** Cards with nothing in them but VERSION/PRODID: nothing to import, counted so the numbers add up. */
  empty: number;
  /** Properties kept unconverted (`vCardProps` and the like) across the saved objects; nothing is lost. */
  unconverted: number;
  /** The file was not valid UTF-8 and was read as this charset instead. */
  charset?: string;
  synced: number;
  alreadyOnServer: number;
  /** The server refused the object (limits, forbidden, ...). */
  failedServer: number;
  startedAt: number;
  updatedAt: number;
  firstVisibleAt?: number;
  savedAt?: number;
  syncedAt?: number;
};

/** One answer of a batched `.../set` for one local object. */
export type SetOutcome =
  | { kind: "created"; serverId: string; state?: string }
  | { kind: "alreadyExists" }
  | { kind: "refused"; reason: string };

export const OUTBOX_CREATE_BATCH = "createBatch";

export type CreateBatchPayload = { importId?: string; ids: string[] };

export type SetErrorLike =
  { type?: string; description?: string; properties?: string[] } | null | undefined;

/**
 * A duplicate UID. Measured on the own stack: `ContactCard/set` answers
 * `invalidProperties` with `properties: []` and the description "A contact with this UID
 * already exists in this address book." (the generic mapper in `JmapSetErrors` would say
 * `properties: ["id"]`, a literal `alreadyExists` exists for Drive). There is no typed code,
 * so the description is matched: a SERVER FOLLOW-UP should give duplicates one typed answer.
 */
export function isAlreadyExistsError(err: SetErrorLike): boolean {
  if (!err) return false;
  if (err.type === "alreadyExists") return true;
  if (err.type !== "invalidProperties") return false;
  if (Array.isArray(err.properties) && err.properties.includes("id")) return true;
  return /already exists/i.test(err.description ?? "");
}
