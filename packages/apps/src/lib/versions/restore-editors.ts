import * as Y from "yjs";

/**
 * Who edited what a save carries, for `X-Wgw-Editors` (spec § API, `editedBy`).
 *
 * The collector learns principal ids two ways:
 * - from update origins: a local edit is the person's own;
 * - from awareness: a peer's awareness state names its username for its Yjs client id,
 *   and every remote update names the client ids that wrote it.
 *
 * It is a display hint: the server keeps only ids with edit access. Updates read from the
 * server or the local database are not counted (they are someone's earlier save).
 */
export type VersionEditorsCollector = {
  /** Learns a client id → principal id pair (awareness). */
  learn(clientId: number, principalId: string): void;
  /** Counts one update applied to the document. */
  noteUpdate(update: Uint8Array, local: boolean): void;
  /** Principal ids of edits not yet saved, sorted. */
  pending(): string[];
  /** A save that carried `sent` landed: those ids are saved, unless they edited again since. */
  landed(sent: readonly string[]): void;
};

/** At most this many ids in one header; the server keeps 50. */
export const MAX_VERSION_EDITORS = 50;

export function createVersionEditorsCollector(self: string | null): VersionEditorsCollector {
  const principalOf = new Map<number, string>();
  /** Clients whose updates arrived before their awareness did. */
  const unknownClients = new Set<number>();
  /** Principal id → number of edits counted, so `landed` keeps one that edited during the save. */
  const pending = new Map<string, number>();
  const sentCounts = new Map<string, number>();

  const add = (principalId: string) =>
    pending.set(principalId, (pending.get(principalId) ?? 0) + 1);

  return {
    learn(clientId, principalId) {
      if (!principalId) return;
      principalOf.set(clientId, principalId);
      if (unknownClients.delete(clientId)) add(principalId);
    },
    noteUpdate(update, local) {
      if (local) {
        if (self) add(self);
        return;
      }
      for (const clientId of updateClients(update)) {
        const principalId = principalOf.get(clientId);
        if (principalId) add(principalId);
        else unknownClients.add(clientId);
      }
    },
    pending() {
      const ids = [...pending.keys()].sort().slice(0, MAX_VERSION_EDITORS);
      sentCounts.clear();
      for (const id of ids) sentCounts.set(id, pending.get(id) ?? 0);
      return ids;
    },
    landed(sent) {
      for (const id of sent) {
        const now = pending.get(id) ?? 0;
        const atSend = sentCounts.get(id) ?? now;
        if (now <= atSend) pending.delete(id);
        else pending.set(id, now - atSend);
      }
      unknownClients.clear();
    },
  };
}

/** The Yjs client ids whose items an update inserts. */
export function updateClients(update: Uint8Array): number[] {
  try {
    const decoded = Y.decodeUpdate(update);
    // Only inserted structs name their writer. A delete set names the deleted items' authors,
    // not who deleted them, so a delete-only update credits nobody.
    return [...new Set<number>(decoded.structs.map((struct) => struct.id.client))];
  } catch {
    return [];
  }
}

/** The header value: comma-separated principal ids, or null when there are none. */
export function versionEditorsHeader(ids: readonly string[]): string | null {
  const clean = ids.filter((id) => id !== "" && !/[,\s]/.test(id));
  return clean.length ? clean.join(",") : null;
}
