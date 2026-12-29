import {
  getNote,
  getNotebooks,
  isNotesCannotCalculateChanges,
  listNotebookChanges,
  listNotebooksWithState,
  listNotes,
  NotesVjournalRequestError,
  noteFromVjournal,
  noteState,
  pullNoteChanges,
  type NotesVjournalNote,
} from "@/lib/api/wgw/notes-vjournal";
import {
  ingestRemoteNote,
  ingestRemoteNoteDestroyed,
  ingestRemoteNotebook,
  ingestRemoteNotebookDestroyed,
} from "@/lib/offline/notes/notes-jmap-inbound";
import {
  listNoteIdsBlockingSyncToken,
  listOutboxNoteIds,
  readNotesBootstrapFromCache,
  readSyncToken,
  writeSyncToken,
} from "@/lib/offline/notes/notes-offline-store";
import { withInboundSyncLock } from "@/lib/offline/core/connectivity-sync-runner";
import { runScopedInbound } from "@/lib/offline/core/inbound-sync";
import { inSyncScope, syncScope } from "@/lib/offline/core/lean-sync";
import { readOpenedItemIds } from "@/lib/offline/core/opened-items";
import { NOTES_DOMAIN } from "@/lib/offline/notes/notes-schema";

type NoteRow = NotesVjournalNote;
type CachedNote = { id: string; scope: string | undefined; createPending: boolean };

function parseTimeMs(value: string | undefined): number | null {
  const ms = value ? Date.parse(value) : Number.NaN;
  return Number.isNaN(ms) ? null : ms;
}

export const NOTES_NOTEBOOKS_TOKEN_KEY = "__notebooks__";

/**
 * The token of the account-wide `Note/changes` state. Before JMAP each notebook
 * had its own REST token; those keys are no longer read, so the first pull
 * after the switch lists every note once.
 */
export const NOTES_ITEMS_TOKEN_KEY = "__notes__";

export type NotesInboundSyncResult = {
  changed: boolean;
  usedFullResync: boolean;
};

async function syncNotebooks(
  username: string,
): Promise<{ changed: boolean; usedFullResync: boolean }> {
  const since = await readSyncToken(username, NOTES_NOTEBOOKS_TOKEN_KEY);
  try {
    if (since === null)
      throw new NotesVjournalRequestError("No notebook state yet", 400, "cannotCalculateChanges");
    const delta = await listNotebookChanges(since);
    let changed = false;
    const changedIds = [...delta.created, ...delta.updated];
    for (const notebook of changedIds.length ? await getNotebooks(changedIds) : []) {
      await ingestRemoteNotebook(username, notebook);
      changed = true;
    }
    for (const id of delta.destroyed) {
      await ingestRemoteNotebookDestroyed(username, id);
      changed = true;
    }
    await writeSyncToken(username, NOTES_NOTEBOOKS_TOKEN_KEY, delta.newState);
    return { changed, usedFullResync: false };
  } catch (error) {
    if (!isNotesCannotCalculateChanges(error)) throw error;
    // One Notebook/get: the list and the state it was read at.
    const { notebooks, state } = await listNotebooksWithState();
    for (const notebook of notebooks) {
      await ingestRemoteNotebook(username, notebook);
    }
    await writeSyncToken(username, NOTES_NOTEBOOKS_TOKEN_KEY, state);
    return { changed: true, usedFullResync: true };
  }
}

/**
 * Inbound pull for reconnect and manual refresh, over JMAP like the live
 * poll (`JmapNotesAdapter`): `Notebook/changes` first, then the account-wide
 * `Note/changes` with the changed notes in the same request, through the
 * shared inbound engine. A full list with no token or on
 * `cannotCalculateChanges`.
 */
export async function syncNotesInbound(username: string): Promise<NotesInboundSyncResult> {
  if (!username) return { changed: false, usedFullResync: false };
  return withInboundSyncLock(NOTES_DOMAIN, username, () => pullNotesInbound(username));
}

async function pullNotesInbound(username: string): Promise<NotesInboundSyncResult> {
  const notebooks = await syncNotebooks(username);
  // Rows a `/changes` pull already brought, so `fetch` asks the server only for the rest.
  const pulled = new Map<string, NoteRow>();

  const notes = await runScopedInbound<NoteRow, CachedNote>([NOTES_ITEMS_TOKEN_KEY], {
    readToken: (scope) => readSyncToken(username, scope),
    writeToken: (scope, token) => writeSyncToken(username, scope, token),
    changes: async (_scope, since) => {
      const { delta, notes: rows } = await pullNoteChanges(since);
      for (const row of rows) pulled.set(row.id, row);
      return delta;
    },
    isCannotCalculateChanges: isNotesCannotCalculateChanges,
    // A full list is every note: what the cache has and the list lacks was
    // deleted elsewhere. Its rows are ingested as they are (no get each).
    list: () => listNotes(),
    currentState: () => noteState(),
    // A note saved while the notes are listed must not fall behind the token.
    readStateBeforeList: true,
    rowId: (row) => row.id,
    fetch: async (id) => {
      const row = pulled.get(id);
      if (row) return row;
      try {
        return await getNote(id);
      } catch (error) {
        if ((error as { status?: number } | undefined)?.status === 404) return null;
        throw error;
      }
    },
    readCached: async () => {
      const cachedBefore = await readNotesBootstrapFromCache(username);
      // Still in the outbox is "not sent yet", not "deleted": leave those alone.
      const queuedIds = await listOutboxNoteIds(username);
      return {
        items: (cachedBefore?.data.notes ?? []).map((note) => ({
          id: note.id,
          scope: NOTES_ITEMS_TOKEN_KEY,
          createPending: Boolean(note.createPending),
        })),
        keep: (note) => note.createPending || queuedIds.has(note.id),
      };
    },
    createApplier: async () => {
      const cached = await readNotesBootstrapFromCache(username);
      const notebookRows = cached?.data.notebookCollections ?? [];
      // `lean` keeps the recent notes, the ones opened, and the ones with a queued write.
      const scope = syncScope("notes");
      const kept =
        scope.mode === "lean"
          ? new Set([
              ...(await readOpenedItemIds(username, "notes")),
              ...(await listOutboxNoteIds(username)),
            ])
          : undefined;
      return {
        accepts: (row) =>
          inSyncScope(
            scope,
            { id: row.id, timeMs: parseTimeMs(row.contentUpdatedAt ?? row.updatedAt) },
            kept,
          ),
        ingest: (row) => ingestRemoteNote(username, noteFromVjournal(row, notebookRows)),
        ingestDestroyed: (id) => ingestRemoteNoteDestroyed(username, id),
        // A stateMismatch row is absent here, so it does not pin a token.
        blocksToken: await listNoteIdsBlockingSyncToken(username),
      };
    },
  });

  return {
    changed: notebooks.changed || notes.changed,
    usedFullResync: notebooks.usedFullResync || notes.usedFullResync,
  };
}
