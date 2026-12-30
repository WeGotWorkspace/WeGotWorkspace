import type { NotesAppBootstrap } from "@/lib/api/mock/notes-bootstrap";
import type { Note } from "@/lib/models/note";
import { markdownToPlainText } from "@/lib/models/note-body-markdown";
import { wgwFetchPrincipal, wgwSettingsStateRead } from "@/lib/api/wgw/http";
import {
  NotesVjournalRequestError,
  setErrorToNotesError,
  withNotes,
} from "@/lib/api/wgw/notes-jmap";
import { mapTaskProjectGroups } from "@/lib/api/wgw/tasks";
import { fetchAllByQuery } from "@/lib/jmap-client/core/fetch-all";
import type { GetResponse, JmapSetError, SetResponse } from "@/lib/jmap-client/core/types";
import { NOTES_USING, type JmapNote, type JmapNotebook } from "@/lib/jmap-client";
import type { NotesNotebookCollection } from "@/lib/models/notes-types";
import {
  cachedCollectionAudience,
  cachedItemAudience,
  wakeAfterCollectionWrite,
} from "@/lib/offline/core/collection-check-now";

export { NotesVjournalRequestError };

export function isNotesCannotCalculateChanges(error: unknown): boolean {
  return error instanceof NotesVjournalRequestError && error.code === "cannotCalculateChanges";
}

export function isNotesNotFound(error: unknown): boolean {
  return (
    error instanceof NotesVjournalRequestError &&
    (error.status === 404 || error.code === "not_found")
  );
}

export function isNotesNotebookHasContents(error: unknown): boolean {
  return (
    error instanceof NotesVjournalRequestError &&
    error.status === 409 &&
    error.code === "notebookHasContents"
  );
}

export function isNotesAlreadyExists(error: unknown): boolean {
  return (
    error instanceof NotesVjournalRequestError &&
    error.status === 409 &&
    error.code === "alreadyExists"
  );
}

export function isNotesForbidden(error: unknown): boolean {
  return error instanceof NotesVjournalRequestError && error.status === 403;
}

export type NotesVjournalNotebook = NotesNotebookCollection & {
  id: string;
  name: string;
};

export type NotesVjournalNote = {
  id: string;
  notebookId: string;
  title: string | null;
  body: string;
  categories: string[];
  /** Deprecated VJOURNAL STATUS (#3140): read `archived`. Cached rows may carry only this. */
  status?: "FINAL" | "CANCELLED" | null;
  /** Read-only until restored. Rows cached before #3140 lack it. */
  archived?: boolean;
  etag: string;
  starred?: boolean;
  /** LAST-MODIFIED, else DTSTAMP, else calendarobjects.lastmodified. */
  updatedAt?: string;
  /** Optional content mtime when the API projects it (collab body saves). */
  contentUpdatedAt?: string;
};

type NotesRequestOpts = {
  signal?: AbortSignal;
  /** The etag the write was based on: the Note/set `wgw:ifMatch` of this note. */
  ifMatch?: string;
};

export type NotesChangesDelta = {
  oldState: string;
  newState: string;
  created: string[];
  updated: string[];
  destroyed: string[];
  hasMoreChanges?: boolean;
};

/** A Note as Note/get returns it, in the shape the app reads. */
export function vjournalNoteFromJmap(note: JmapNote): NotesVjournalNote {
  return {
    id: note.id,
    notebookId: note.notebookId,
    title: note.title ?? null,
    body: note.body ?? "",
    categories: note.categories ?? [],
    status: note.status ?? null,
    archived: note.archived,
    etag: note.etag ?? "",
    starred: note.starred,
    updatedAt: note.updatedAt,
    contentUpdatedAt: note.contentUpdatedAt,
  };
}

function notebookFromJmap(notebook: JmapNotebook): NotesVjournalNotebook {
  return notebook as unknown as NotesVjournalNotebook;
}

function notFound(what: "Note" | "Notebook", id: string): NotesVjournalRequestError {
  return new NotesVjournalRequestError(`${what} ${id} not found`, 404, "not_found");
}

/** The one write's outcome in a /set answer: throws its refusal. */
function writtenOrThrow<T>(
  where: string,
  refused: Record<string, JmapSetError> | null | undefined,
  key: string,
  record: T | undefined,
): T {
  const error = refused?.[key];
  if (error) throw setErrorToNotesError(where, error);
  if (record === undefined) {
    throw new NotesVjournalRequestError(`${where}: the written record did not come back`, 502);
  }
  return record;
}

function changesDelta(row: {
  oldState?: string | null;
  newState: string;
  created?: string[];
  updated?: string[];
  destroyed?: string[];
  hasMoreChanges?: boolean;
}): NotesChangesDelta {
  return {
    oldState: row.oldState ?? "0",
    newState: row.newState,
    created: [...(row.created ?? [])],
    updated: [...(row.updated ?? [])],
    destroyed: [...(row.destroyed ?? [])],
    ...(row.hasMoreChanges === true ? { hasMoreChanges: true } : {}),
  };
}

export async function listNotebooks(opts?: {
  signal?: AbortSignal;
}): Promise<NotesVjournalNotebook[]> {
  void opts;
  return withNotes(async ({ notes, accountId }) =>
    (await notes.getNotebooks(accountId)).list.map(notebookFromJmap),
  );
}

/** Every notebook, and the Notebook state they were read at (one `Notebook/get`). */
export async function listNotebooksWithState(): Promise<{
  notebooks: NotesVjournalNotebook[];
  state: string;
}> {
  return withNotes(async ({ notes, accountId }) => {
    const all = await notes.getNotebooks(accountId);
    return { notebooks: all.list.map(notebookFromJmap), state: all.state };
  });
}

/** The listed notebooks the caller can still see (one `Notebook/get`). */
export async function getNotebooks(notebookIds: string[]): Promise<NotesVjournalNotebook[]> {
  return withNotes(async ({ notes, accountId }) =>
    (await notes.getNotebooks(accountId, notebookIds)).list.map(notebookFromJmap),
  );
}

/**
 * `Notebook/changes` since `since`. Without a state: every notebook counts as
 * created, with the state to resume from.
 */
export async function listNotebookChanges(
  since?: string | null,
  opts?: { signal?: AbortSignal },
): Promise<NotesChangesDelta> {
  void opts;
  return withNotes(async ({ notes, accountId }) => {
    if (!since) {
      const all = await notes.getNotebooks(accountId);
      return changesDelta({ newState: all.state, created: all.list.map((item) => item.id) });
    }
    return changesDelta(await notes.notebookChanges(accountId, since));
  });
}

/** The account's Note state now (an empty `Note/get`): where a pull resumes from. */
export async function noteState(): Promise<string> {
  return withNotes(async ({ notes, accountId }) => (await notes.getNotes(accountId, [])).state);
}

/** `Note/changes` since `since`, with the changed notes, in one request. */
export async function pullNoteChanges(
  since: string,
): Promise<{ delta: NotesChangesDelta; notes: NotesVjournalNote[] }> {
  return withNotes(async ({ notes, accountId }) => {
    const pulled = await notes.pullNoteChanges(accountId, since);
    return { delta: changesDelta(pulled.changes), notes: pulled.notes.map(vjournalNoteFromJmap) };
  });
}

/**
 * Every notebook and every note, as Notes opens: one JMAP request while the
 * notes fit one page (`Notebook/get` + `Note/query` + `Note/get`), then one
 * request per further page, whatever the number of notebooks.
 */
export async function openNotesLists(): Promise<{
  notebooks: NotesVjournalNotebook[];
  notes: NotesVjournalNote[];
}> {
  return withNotes(async ({ notes, accountId }) => {
    const lists = await notes.openLists(accountId);
    return {
      notebooks: lists.notebooks.list.map(notebookFromJmap),
      notes: lists.notes.map(vjournalNoteFromJmap),
    };
  });
}

/** Every note the caller can read, or those of one notebook (`Note/query` + `Note/get`). */
export async function listNotes(opts?: {
  notebookId?: string;
  signal?: AbortSignal;
}): Promise<NotesVjournalNote[]> {
  return withNotes(async ({ notes, accountId }) => {
    const all = await fetchAllByQuery<JmapNote>(notes.client, {
      accountId,
      type: "Note",
      using: NOTES_USING,
      ...(opts?.notebookId ? { filter: { inNotebook: opts.notebookId } } : {}),
    });
    return all.list.map(vjournalNoteFromJmap);
  });
}

export async function getNote(
  noteId: string,
  opts?: { signal?: AbortSignal },
): Promise<NotesVjournalNote> {
  const found = await withNotes(async ({ notes, accountId }) => {
    const response = await notes.client.request(
      [["Note/get", { accountId, ids: [noteId] }, "g"]],
      NOTES_USING,
      opts?.signal ? { signal: opts.signal } : undefined,
    );
    const [name, args] = response.methodResponses[0] ?? [];
    if (name !== "Note/get") throw new NotesVjournalRequestError("Note/get failed", 502);
    return (args as unknown as GetResponse<JmapNote>).list[0];
  });
  if (!found) throw notFound("Note", noteId);
  return vjournalNoteFromJmap(found);
}

export type NoteCreateBody = {
  notebookId: string;
  title?: string | null;
  body?: string;
  categories?: string[];
  archived?: boolean;
  /** The caller's own star, set with the create. */
  starred?: boolean;
  uid?: string;
};

export async function createNote(
  body: NoteCreateBody,
  opts?: NotesRequestOpts,
): Promise<NotesVjournalNote> {
  const created = await withNotes(async ({ notes, accountId }) => {
    const { set } = await notes.writeNotes(
      accountId,
      { create: { c0: { ...body } } },
      opts?.signal ? { signal: opts.signal } : undefined,
    );
    return writtenOrThrow(
      "Note/set create",
      set.notCreated,
      "c0",
      set.created?.c0 as JmapNote | undefined,
    );
  });
  const json = vjournalNoteFromJmap(created);
  wakeAfterCollectionWrite([cachedCollectionAudience("notes", [json.notebookId])]);
  return json;
}

export type NotePatch = {
  notebookId?: string;
  title?: string | null;
  body?: string;
  categories?: string[];
  categoriesAdd?: string[];
  categoriesRemove?: string[];
  archived?: boolean;
  /** The caller's own star; on its own it needs no `ifMatch`. */
  starred?: boolean;
};

async function updateNote(
  noteId: string,
  patch: NotePatch,
  opts?: NotesRequestOpts,
): Promise<NotesVjournalNote> {
  const written = await withNotes(async ({ notes, accountId }) => {
    const { set, records } = await notes.writeNotes(
      accountId,
      {
        update: { [noteId]: { ...patch } },
        ...(opts?.ifMatch ? { ifMatch: { [noteId]: opts.ifMatch } } : {}),
      },
      opts?.signal ? { signal: opts.signal } : undefined,
    );
    return writtenOrThrow("Note/set update", set.notUpdated, noteId, records.get(noteId));
  });
  return vjournalNoteFromJmap(written);
}

export async function patchNote(
  noteId: string,
  patch: NotePatch,
  opts?: NotesRequestOpts,
): Promise<NotesVjournalNote> {
  const before = cachedItemAudience("notes", noteId);
  const json = await updateNote(noteId, patch, opts);
  wakeAfterCollectionWrite([before, cachedCollectionAudience("notes", [json.notebookId])]);
  return json;
}

export async function deleteNote(noteId: string, opts?: NotesRequestOpts): Promise<void> {
  const before = cachedItemAudience("notes", noteId);
  await withNotes(async ({ notes, accountId }) => {
    const { set } = await notes.writeNotes(
      accountId,
      {
        destroy: [noteId],
        ...(opts?.ifMatch ? { ifMatch: { [noteId]: opts.ifMatch } } : {}),
      },
      opts?.signal ? { signal: opts.signal } : undefined,
    );
    writtenOrThrow("Note/set destroy", set.notDestroyed, noteId, null);
  });
  wakeAfterCollectionWrite([before]);
}

/** The caller's own star: never writes the note, so it needs no etag. */
export async function starNote(
  noteId: string,
  opts?: NotesRequestOpts,
): Promise<NotesVjournalNote> {
  return updateNote(noteId, { starred: true }, { signal: opts?.signal });
}

export async function unstarNote(
  noteId: string,
  opts?: NotesRequestOpts,
): Promise<NotesVjournalNote> {
  return updateNote(noteId, { starred: false }, { signal: opts?.signal });
}

export async function createNotebook(
  body: { name: string; color?: string | null; groupSlug?: string | null },
  opts?: NotesRequestOpts,
): Promise<NotesVjournalNotebook> {
  const created = await withNotes(async ({ notes, accountId }) => {
    const { set } = await notes.writeNotebooks(
      accountId,
      { create: { n0: { ...body } } },
      opts?.signal ? { signal: opts.signal } : undefined,
    );
    return writtenOrThrow(
      "Notebook/set create",
      set.notCreated,
      "n0",
      (set as SetResponse<JmapNotebook>).created?.n0 as JmapNotebook | undefined,
    );
  });
  const json = notebookFromJmap(created);
  wakeAfterCollectionWrite([], json);
  return json;
}

export async function patchNotebook(
  notebookId: string,
  patch: {
    name?: string;
    color?: string | null;
    groupSlug?: string | null;
    shareWith?: Record<string, { mayWriteAll?: boolean; mayReadItems?: boolean } | null> | null;
  },
  opts?: NotesRequestOpts,
): Promise<NotesVjournalNotebook> {
  const before = cachedCollectionAudience("notes", [notebookId]);
  const written = await withNotes(async ({ notes, accountId }) => {
    const { set, records } = await notes.writeNotebooks(
      accountId,
      { update: { [notebookId]: { ...patch } } },
      opts?.signal ? { signal: opts.signal } : undefined,
    );
    return writtenOrThrow(
      "Notebook/set update",
      set.notUpdated,
      notebookId,
      records.get(notebookId),
    );
  });
  const json = notebookFromJmap(written);
  wakeAfterCollectionWrite([before], json);
  return json;
}

export async function deleteNotebook(
  notebookId: string,
  opts?: NotesRequestOpts & { onDestroyRemoveContents?: boolean; moveNotesTo?: string },
): Promise<void> {
  const before = cachedCollectionAudience("notes", [notebookId]);
  await withNotes(async ({ notes, accountId }) => {
    const { set } = await notes.writeNotebooks(
      accountId,
      {
        destroy: [notebookId],
        ...(opts?.onDestroyRemoveContents === true ? { onDestroyRemoveContents: true } : {}),
        ...(opts?.moveNotesTo ? { moveNotesTo: opts.moveNotesTo } : {}),
      },
      opts?.signal ? { signal: opts.signal } : undefined,
    );
    writtenOrThrow("Notebook/set destroy", set.notDestroyed, notebookId, null);
  });
  wakeAfterCollectionWrite([before]);
}

function wordCountFromText(text: string): number {
  const t = text.trim();
  if (!t) return 0;
  return t.split(/\s+/).filter(Boolean).length;
}

function splitBodyParagraphs(body: string): string[] {
  const t = body.trim();
  if (!t) return [""];
  const parts = t
    .split(/\n\n+/)
    .map((p) => p.trim())
    .filter(Boolean);
  return parts.length > 0 ? parts : [t];
}

function excerptFromBody(body: string, max = 180): string {
  const text = markdownToPlainText(body);
  if (text.length <= max) return text;
  return `${text.slice(0, max - 1)}…`;
}

export function noteFromVjournal(
  row: NotesVjournalNote,
  notebooks: readonly NotesVjournalNotebook[],
): Note {
  const notebook = notebooks.find((item) => item.id === row.notebookId);
  const body = splitBodyParagraphs(row.body ?? "");
  const flat = body.join("\n\n");
  const title = row.title == null ? undefined : row.title;
  const metadataUpdatedAt = row.updatedAt;
  // Same display rule as noteFromWgwItem: content mtime, else LAST-MODIFIED/DTSTAMP.
  const displayDate = row.contentUpdatedAt ?? metadataUpdatedAt ?? "—";
  return {
    id: row.id,
    notebook: notebook?.name ?? row.notebookId,
    notebookId: row.notebookId,
    title: title ?? undefined,
    etag: row.etag,
    excerpt: excerptFromBody(row.body ?? ""),
    body,
    tags: row.categories ?? [],
    wordCount: wordCountFromText(flat),
    category: "Note",
    date: displayDate,
    ...(metadataUpdatedAt !== undefined ? { updatedAt: metadataUpdatedAt } : {}),
    starred: row.starred,
    archived: row.archived ?? row.status === "CANCELLED",
    scope: notebook?.scope,
    groupSlug: notebook?.groupSlug,
    myRights: notebook?.myRights
      ? { mayEditContent: notebook.myRights.mayWriteAll === true }
      : undefined,
    isShared: notebook?.isSharee === true || Boolean(notebook?.shareWith),
  };
}

export async function fetchNotesVjournalBootstrap(): Promise<NotesAppBootstrap> {
  const session = await wgwFetchPrincipal();
  // Stays undefined when the Teams could not be loaded: not the same as "no Team".
  let groups: NotesAppBootstrap["data"]["groups"];
  const settingsRead = await wgwSettingsStateRead.read();
  if (settingsRead.ok) {
    const settings = settingsRead.json as {
      groups?: { id: string; displayName: string; isTeamAdmin?: boolean }[];
    };
    if (Array.isArray(settings.groups)) {
      groups = mapTaskProjectGroups(settings.groups);
    }
  }
  const lists = await openNotesLists();
  const notebooks = lists.notebooks;
  const notes: Note[] = lists.notes.map((item) => noteFromVjournal(item, notebooks));
  const tags = [...new Set(notes.flatMap((note) => note.tags))];
  const ownedNames = notebooks
    .filter((notebook) => !notebook.isSharee)
    .map((notebook) => notebook.name);
  return {
    data: {
      notes,
      notebooks: ownedNames,
      tags,
      notebookCollections: notebooks,
      groups,
    },
    session,
  };
}
