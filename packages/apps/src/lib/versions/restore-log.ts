import * as Y from "yjs";
import { COLLAB_RESTORES_ARRAY, type CollabRestoreEntry, VERSION_LIMITS } from "./types";

/**
 * The root `Y.Array` `collab-restores` (spec § Restore in an open editor): every restore
 * appends `{versionId, by, at}` in its own transaction, and the array keeps the last
 * `RESTORES_KEPT` entries. Peers read it to tell people what was restored while they were
 * away (the notice is chunk D; this module only reads and writes the data).
 */
export function restoresArray(doc: Y.Doc): Y.Array<CollabRestoreEntry> {
  return doc.getArray<CollabRestoreEntry>(COLLAB_RESTORES_ARRAY);
}

/** Appends one entry and trims the oldest. Call it inside the restore transaction. */
export function appendRestoreEntry(doc: Y.Doc, entry: CollabRestoreEntry): void {
  const log = restoresArray(doc);
  log.push([{ versionId: entry.versionId, by: entry.by, at: entry.at }]);
  const extra = log.length - VERSION_LIMITS.RESTORES_KEPT;
  if (extra > 0) log.delete(0, extra);
}

/** Well-formed entries, oldest first. A malformed entry (an older or foreign client) is skipped. */
export function readRestoreEntries(doc: Y.Doc): CollabRestoreEntry[] {
  // Reading must not create the root on a document that never had a restore.
  if (!doc.share.has(COLLAB_RESTORES_ARRAY)) return [];
  return restoresArray(doc)
    .toArray()
    .filter(
      (entry): entry is CollabRestoreEntry =>
        typeof entry === "object" &&
        entry !== null &&
        typeof entry.versionId === "string" &&
        typeof entry.by === "string" &&
        typeof entry.at === "string",
    );
}

/** Identity of an entry: two restores of the same version by the same person differ in time. */
export function restoreEntryKey(entry: CollabRestoreEntry): string {
  return `${entry.versionId}\u0000${entry.by}\u0000${entry.at}`;
}

/** The entries that are not in `seen` (keys the person already knew), oldest first. */
export function newRestoreEntries(
  entries: readonly CollabRestoreEntry[],
  seen: ReadonlySet<string>,
): CollabRestoreEntry[] {
  return entries.filter((entry) => !seen.has(restoreEntryKey(entry)));
}

export type ClassifiedRestores = {
  /** Made while this browser was connected: a quiet toast each. */
  live: CollabRestoreEntry[];
  /** Made before this browser (re)connected: one notice that lists them. */
  whileAway: CollabRestoreEntry[];
};

/**
 * Splits new entries by when they were made against when this browser last connected
 * (`connectedSinceMs`). Times come from the restorer's clock, so a skewed clock can put an
 * entry made just around a reconnect on the other side.
 */
export function classifyRestores(
  entries: readonly CollabRestoreEntry[],
  connectedSinceMs: number,
): ClassifiedRestores {
  const out: ClassifiedRestores = { live: [], whileAway: [] };
  for (const entry of entries) {
    const at = Date.parse(entry.at);
    (Number.isFinite(at) && at < connectedSinceMs ? out.whileAway : out.live).push(entry);
  }
  return out;
}
