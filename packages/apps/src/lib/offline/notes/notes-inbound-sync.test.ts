import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  NOTES_ITEMS_TOKEN_KEY,
  NOTES_NOTEBOOKS_TOKEN_KEY,
  syncNotesInbound,
} from "@/lib/offline/notes/notes-inbound-sync";

const listNotebookChanges = vi.fn();
const pullNoteChanges = vi.fn();
const noteState = vi.fn();
const getNotebooks = vi.fn();
const getNote = vi.fn();
const listNotebooksWithState = vi.fn();
const listNotes = vi.fn();
const readToken = vi.fn();
const writeToken = vi.fn();
const readCache = vi.fn();
const blockingIds = vi.fn<() => Promise<Set<string>>>();
const outboxIds = vi.fn<() => Promise<Set<string>>>();
const ingestNote = vi.fn();
const ingestNoteDestroyed = vi.fn();
const ingestNotebook = vi.fn();
const ingestNotebookDestroyed = vi.fn();

vi.mock("@/lib/api/wgw/notes-vjournal", () => ({
  NotesVjournalRequestError: class extends Error {
    constructor(
      message: string,
      readonly status: number,
      readonly code?: string,
    ) {
      super(message);
    }
  },
  listNotebookChanges: (...args: unknown[]) => listNotebookChanges(...args),
  pullNoteChanges: (...args: unknown[]) => pullNoteChanges(...args),
  noteState: (...args: unknown[]) => noteState(...args),
  getNotebooks: (...args: unknown[]) => getNotebooks(...args),
  getNote: (...args: unknown[]) => getNote(...args),
  listNotebooksWithState: (...args: unknown[]) => listNotebooksWithState(...args),
  listNotes: (...args: unknown[]) => listNotes(...args),
  noteFromVjournal: (row: { id: string }) => ({
    id: row.id,
    category: "Note",
    date: "—",
    excerpt: "",
    body: [""],
    notebook: "General",
    tags: [],
    wordCount: 0,
  }),
  isNotesCannotCalculateChanges: (error: unknown) =>
    Boolean(
      error &&
      typeof error === "object" &&
      (error as { code?: string }).code === "cannotCalculateChanges",
    ),
}));

vi.mock("@/lib/offline/notes/notes-offline-store", () => ({
  readSyncToken: (...args: unknown[]) => readToken(...args),
  writeSyncToken: (...args: unknown[]) => writeToken(...args),
  readNotesBootstrapFromCache: () => readCache(),
  listNoteIdsBlockingSyncToken: () => blockingIds(),
  listOutboxNoteIds: () => outboxIds(),
}));

vi.mock("@/lib/offline/notes/notes-jmap-inbound", () => ({
  ingestRemoteNote: (...args: unknown[]) => ingestNote(...args),
  ingestRemoteNoteDestroyed: (...args: unknown[]) => ingestNoteDestroyed(...args),
  ingestRemoteNotebook: (...args: unknown[]) => ingestNotebook(...args),
  ingestRemoteNotebookDestroyed: (...args: unknown[]) => ingestNotebookDestroyed(...args),
}));

const unchangedNotebooks = {
  oldState: "tok-1",
  newState: "tok-2",
  created: [],
  updated: [],
  destroyed: [],
};
const delta = (
  changes: Partial<{ created: string[]; updated: string[]; destroyed: string[] }>,
) => ({
  oldState: "tok-1",
  newState: "note-tok-2",
  created: [],
  updated: [],
  destroyed: [],
  ...changes,
});
const row = (id: string, notebookId = "notes-general") => ({
  id,
  notebookId,
  title: id,
  body: "",
  categories: [],
  etag: '"1"',
});

describe("syncNotesInbound", () => {
  beforeEach(() => {
    for (const mock of [
      listNotebookChanges,
      pullNoteChanges,
      noteState,
      getNotebooks,
      getNote,
      listNotebooksWithState,
      listNotes,
      readToken,
      writeToken,
      readCache,
      blockingIds,
      ingestNote,
      ingestNoteDestroyed,
      ingestNotebook,
      ingestNotebookDestroyed,
    ]) {
      mock.mockReset();
    }
    readToken.mockResolvedValue("tok-1");
    blockingIds.mockResolvedValue(new Set());
    outboxIds.mockResolvedValue(new Set());
    readCache.mockResolvedValue({
      data: { notebookCollections: [{ id: "notes-general", name: "General" }], notes: [] },
    });
    listNotebookChanges.mockResolvedValue(unchangedNotebooks);
    ingestNote.mockResolvedValue("upserted");
    ingestNoteDestroyed.mockResolvedValue("removed");
    ingestNotebook.mockResolvedValue("upserted");
    ingestNotebookDestroyed.mockResolvedValue("removed");
  });

  it("persists both tokens and ingests the notes the pull brought, with no get each", async () => {
    pullNoteChanges.mockResolvedValue({
      delta: delta({ created: ["n-new"] }),
      notes: [row("n-new")],
    });

    const result = await syncNotesInbound("ada");

    expect(result.usedFullResync).toBe(false);
    expect(pullNoteChanges).toHaveBeenCalledWith("tok-1");
    expect(listNotes).not.toHaveBeenCalled();
    expect(getNote).not.toHaveBeenCalled();
    expect(ingestNote).toHaveBeenCalledWith("ada", expect.objectContaining({ id: "n-new" }));
    expect(writeToken).toHaveBeenCalledWith("ada", NOTES_NOTEBOOKS_TOKEN_KEY, "tok-2");
    expect(writeToken).toHaveBeenCalledWith("ada", NOTES_ITEMS_TOKEN_KEY, "note-tok-2");
  });

  it("reads changed notebooks in one get", async () => {
    listNotebookChanges.mockResolvedValue({
      ...unchangedNotebooks,
      created: ["a"],
      updated: ["b"],
    });
    getNotebooks.mockResolvedValue([
      { id: "a", name: "A" },
      { id: "b", name: "B" },
    ]);
    pullNoteChanges.mockResolvedValue({ delta: delta({}), notes: [] });

    await syncNotesInbound("ada");

    expect(getNotebooks).toHaveBeenCalledTimes(1);
    expect(getNotebooks).toHaveBeenCalledWith(["a", "b"]);
    expect(ingestNotebook).toHaveBeenCalledTimes(2);
  });

  it("lists notebooks in full, with their state, when there is no notebook token", async () => {
    readToken.mockImplementation(async (_user: string, key: string) =>
      key === NOTES_NOTEBOOKS_TOKEN_KEY ? null : "tok-1",
    );
    listNotebooksWithState.mockResolvedValue({
      notebooks: [{ id: "a", name: "A" }],
      state: "nb-9",
    });
    pullNoteChanges.mockResolvedValue({ delta: delta({}), notes: [] });

    const result = await syncNotesInbound("ada");

    expect(listNotebookChanges).not.toHaveBeenCalled();
    expect(ingestNotebook).toHaveBeenCalledWith("ada", { id: "a", name: "A" });
    expect(writeToken).toHaveBeenCalledWith("ada", NOTES_NOTEBOOKS_TOKEN_KEY, "nb-9");
    expect(result.usedFullResync).toBe(true);
  });

  it("without a note token, lists every note once and drops cached notes the server no longer has", async () => {
    readToken.mockImplementation(async (_user: string, key: string) =>
      key === NOTES_NOTEBOOKS_TOKEN_KEY ? "tok-1" : null,
    );
    noteState.mockResolvedValue("note-tok-9");
    listNotes.mockResolvedValue([row("n-kept")]);
    readCache.mockResolvedValue({
      data: {
        notebookCollections: [{ id: "notes-general", name: "General" }],
        notes: [
          { id: "n-kept", notebookId: "notes-general", notebook: "General" },
          { id: "n-deleted-elsewhere", notebookId: "notes-work", notebook: "Work" },
        ],
      },
    });

    const result = await syncNotesInbound("ada");

    expect(result.usedFullResync).toBe(true);
    expect(listNotes).toHaveBeenCalledTimes(1);
    expect(pullNoteChanges).not.toHaveBeenCalled();
    // One list, not one get per note.
    expect(getNote).not.toHaveBeenCalled();
    expect(ingestNote).toHaveBeenCalledWith("ada", expect.objectContaining({ id: "n-kept" }));
    expect(ingestNoteDestroyed).toHaveBeenCalledWith("ada", "n-deleted-elsewhere");
    expect(ingestNoteDestroyed).not.toHaveBeenCalledWith("ada", "n-kept");
    expect(writeToken).toHaveBeenCalledWith("ada", NOTES_ITEMS_TOKEN_KEY, "note-tok-9");
  });

  it("lists in full when the server can no longer calculate the changes", async () => {
    pullNoteChanges.mockRejectedValue(
      Object.assign(new Error("old"), { status: 400, code: "cannotCalculateChanges" }),
    );
    noteState.mockResolvedValue("note-tok-9");
    listNotes.mockResolvedValue([row("n-1")]);

    const result = await syncNotesInbound("ada");

    expect(result.usedFullResync).toBe(true);
    expect(writeToken).toHaveBeenCalledWith("ada", NOTES_ITEMS_TOKEN_KEY, "note-tok-9");
  });

  it("does not prune a note that is still queued, so it is not reported as a conflict", async () => {
    readToken.mockImplementation(async (_user: string, key: string) =>
      key === NOTES_NOTEBOOKS_TOKEN_KEY ? "tok-1" : null,
    );
    noteState.mockResolvedValue("s");
    listNotes.mockResolvedValue([]);
    outboxIds.mockResolvedValue(new Set(["n-in-outbox"]));
    readCache.mockResolvedValue({
      data: {
        notebookCollections: [{ id: "notes-general", name: "General" }],
        notes: [
          { id: "n-create-pending", notebookId: "notes-general", createPending: true },
          { id: "n-in-outbox", notebookId: "notes-general" },
        ],
      },
    });

    await syncNotesInbound("ada");

    expect(ingestNoteDestroyed).not.toHaveBeenCalled();
  });

  it("upserts a note that moved to another notebook", async () => {
    pullNoteChanges.mockResolvedValue({
      delta: delta({ updated: ["n-moved"] }),
      notes: [row("n-moved", "notes-work")],
    });

    await syncNotesInbound("ada");

    expect(ingestNote).toHaveBeenCalledWith("ada", expect.objectContaining({ id: "n-moved" }));
    expect(ingestNoteDestroyed).not.toHaveBeenCalled();
  });

  it("gets a changed note the pull did not bring, and counts a 404 as destroyed", async () => {
    pullNoteChanges.mockResolvedValue({
      delta: delta({ updated: ["n-late", "n-gone"] }),
      notes: [],
    });
    getNote.mockImplementation(async (id: string) => {
      if (id === "n-gone") throw Object.assign(new Error("gone"), { status: 404 });
      return row(id);
    });

    await syncNotesInbound("ada");

    expect(ingestNote).toHaveBeenCalledWith("ada", expect.objectContaining({ id: "n-late" }));
    expect(ingestNoteDestroyed).toHaveBeenCalledWith("ada", "n-gone");
  });

  it("removes a notebook the server destroyed", async () => {
    listNotebookChanges.mockResolvedValue({ ...unchangedNotebooks, destroyed: ["notes-gone"] });
    pullNoteChanges.mockResolvedValue({ delta: delta({}), notes: [] });

    await syncNotesInbound("ada");

    expect(ingestNotebookDestroyed).toHaveBeenCalledWith("ada", "notes-gone");
  });

  it("does not report changed when an upsert ingest skips without writing", async () => {
    blockingIds.mockResolvedValue(new Set(["n-queued-delete"]));
    pullNoteChanges.mockResolvedValue({
      delta: delta({ updated: ["n-queued-delete"] }),
      notes: [row("n-queued-delete")],
    });
    ingestNote.mockResolvedValue("skipped-pending");

    const result = await syncNotesInbound("ada");

    expect(result.changed).toBe(false);
    expect(writeToken).toHaveBeenCalledWith("ada", NOTES_NOTEBOOKS_TOKEN_KEY, "tok-2");
    expect(writeToken).not.toHaveBeenCalledWith("ada", NOTES_ITEMS_TOKEN_KEY, "note-tok-2");
  });

  it("does not advance the sync token when a destroy is still pending", async () => {
    blockingIds.mockResolvedValue(new Set(["n-skipped"]));
    pullNoteChanges.mockResolvedValue({ delta: delta({ destroyed: ["n-skipped"] }), notes: [] });
    ingestNoteDestroyed.mockResolvedValue("skipped-pending");

    const result = await syncNotesInbound("ada");

    expect(result.changed).toBe(false);
    expect(writeToken).not.toHaveBeenCalledWith("ada", NOTES_ITEMS_TOKEN_KEY, "note-tok-2");
  });

  it("advances the sync token when the skipped destroy is a non-retryable stateMismatch", async () => {
    pullNoteChanges.mockResolvedValue({ delta: delta({ destroyed: ["n-stuck"] }), notes: [] });
    ingestNoteDestroyed.mockResolvedValue("skipped-pending");

    await syncNotesInbound("ada");

    expect(writeToken).toHaveBeenCalledWith("ada", NOTES_ITEMS_TOKEN_KEY, "note-tok-2");
  });
});
