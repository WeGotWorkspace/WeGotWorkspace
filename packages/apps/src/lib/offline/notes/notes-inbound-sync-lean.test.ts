/**
 * @vitest-environment jsdom
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { syncNotesInboundFromRest } from "@/lib/offline/notes/notes-inbound-sync";
import { setStorageMode } from "@/lib/offline/core/storage-policy";

const ingestNote = vi.fn();
const listNotes = vi.fn();
const DAY_MS = 24 * 60 * 60 * 1000;

vi.mock("@/lib/api/wgw/notes-vjournal", () => ({
  listNotebookChanges: async () => ({ newState: "t2", created: [], updated: [], destroyed: [] }),
  listNoteChanges: async () => ({ newState: "n9", created: [], updated: [], destroyed: [] }),
  getNotebook: vi.fn(),
  getNote: vi.fn(),
  listNotebooks: vi.fn(),
  listNotes: (...args: unknown[]) => listNotes(...args),
  noteFromVjournal: (row: { id: string }) => ({ id: row.id }),
  isNotesCannotCalculateChanges: () => false,
  isNotesNotFound: () => false,
}));
vi.mock("@/lib/offline/notes/notes-offline-store", () => ({
  readSyncToken: async (_user: string, key: string) => (key === "__notebooks__" ? "t1" : null),
  writeSyncToken: vi.fn(),
  readNotesBootstrapFromCache: async () => ({
    data: { notebookCollections: [{ id: "nb", name: "General" }], notes: [] },
  }),
  listNoteIdsBlockingSyncToken: async () => new Set(),
  listOutboxNoteIds: async () => new Set(["queued-old"]),
}));
vi.mock("@/lib/offline/notes/notes-jmap-inbound", () => ({
  ingestRemoteNote: (...args: unknown[]) => ingestNote(...args),
  ingestRemoteNoteDestroyed: vi.fn(),
  ingestRemoteNotebook: vi.fn(),
  ingestRemoteNotebookDestroyed: vi.fn(),
}));
vi.mock("@/lib/offline/core/opened-items", () => ({
  readOpenedItemIds: async () => new Set(["opened-old"]),
}));

function note(id: string, daysAgo: number) {
  return {
    id,
    notebookId: "nb",
    title: id,
    body: "",
    categories: [],
    updatedAt: new Date(Date.now() - daysAgo * DAY_MS).toISOString(),
  };
}

function ingestedIds(): string[] {
  return ingestNote.mock.calls.map((call) => (call[1] as { id: string }).id).sort();
}

describe("syncNotesInboundFromRest by storage mode", () => {
  beforeEach(() => {
    localStorage.clear();
    ingestNote.mockReset().mockResolvedValue("upserted");
    listNotes
      .mockReset()
      .mockResolvedValue([
        note("recent", 2),
        note("old", 90),
        note("opened-old", 90),
        note("queued-old", 90),
      ]);
  });

  it("ingests every note in full, as before", async () => {
    await syncNotesInboundFromRest("ada");
    expect(ingestedIds()).toEqual(["old", "opened-old", "queued-old", "recent"]);
  });

  it("ingests the recent notes, opened ones and queued ones in lean", async () => {
    setStorageMode("notes", "lean");
    await syncNotesInboundFromRest("ada");
    expect(ingestedIds()).toEqual(["opened-old", "queued-old", "recent"]);
  });
});
