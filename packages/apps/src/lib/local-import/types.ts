/**
 * Spike (#2388 direction): the format-agnostic seams of a local-first import.
 * A domain (Contacts, Notes, Tasks, Calendar) declares only the four things
 * below; everything else (record, writer, pacing, status) is shared.
 *
 *  (a) parse:   file text -> local items       (per format, runs in a worker)
 *  (b) writer:  `commitChunk` (this folder)    (one transaction per chunk)
 *  (c) sync:    one batched outbox op per domain over its JMAP `â¦/set`
 *  (d) status:  `ImportStatusChip` + a "Not synced yet" filter the app declares
 */

/** The one active import of a domain, kept as a meta row so reloads and other tabs see it. */
export type LocalImportRecord = {
  id: string;
  fileName: string;
  /** Address book, notebook, task list or calendar the objects land in. */
  containerId: string;
  /** saving: parsing + writing to this device; syncing: sending; done: nothing left to send. */
  phase: "saving" | "syncing" | "done";
  total: number;
  saved: number;
  /** UID already on this device (or twice in the file). */
  skipped: number;
  /** Not convertible on this device (size / property limits): kept as an object with an error. */
  failedLocal: number;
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

/** One answer of a batched `â¦/set` for one local object. */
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
