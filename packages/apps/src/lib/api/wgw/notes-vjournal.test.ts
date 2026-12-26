import { beforeEach, describe, expect, it, vi } from "vitest";
import { noteListTitle } from "@/notes-core/src/notes-note-utils";
import { noteFromVjournal, type NotesVjournalNotebook } from "@/lib/api/wgw/notes-vjournal";

const wgwFetch = vi.fn();

vi.mock("@/lib/api/wgw/http", () => ({
  wgwFetch: (...args: unknown[]) => wgwFetch(...args),
  wgwFetchPrincipal: vi.fn(),
  wgwReadJson: vi.fn(async () => ({})),
}));

const notebooks: NotesVjournalNotebook[] = [
  { id: "notes-general", name: "General", color: "#14b8a6", isSharee: false },
];

describe("noteFromVjournal", () => {
  it("maps updatedAt onto display date and keeps metadata updatedAt", () => {
    const mapped = noteFromVjournal(
      {
        id: "n-1",
        notebookId: "notes-general",
        title: "Hello",
        body: "Body",
        categories: ["ideas"],
        status: null,
        etag: '"1"',
        updatedAt: "2026-08-10T12:00:00.000Z",
      },
      notebooks,
    );

    expect(mapped.date).toBe("2026-08-10T12:00:00.000Z");
    expect(mapped.updatedAt).toBe("2026-08-10T12:00:00.000Z");
  });

  it("prefers contentUpdatedAt for the footer/list display date", () => {
    const mapped = noteFromVjournal(
      {
        id: "n-2",
        notebookId: "notes-general",
        title: "Hello",
        body: "Body",
        categories: [],
        status: null,
        etag: '"1"',
        updatedAt: "2024-01-01T00:00:00.000Z",
        contentUpdatedAt: "2026-06-01T12:00:00.000Z",
      },
      notebooks,
    );

    expect(mapped.date).toBe("2026-06-01T12:00:00.000Z");
    expect(mapped.updatedAt).toBe("2024-01-01T00:00:00.000Z");
  });

  it("maps STATUS CANCELLED to archived and FINAL/null to not archived", () => {
    const cancelled = noteFromVjournal(
      {
        id: "n-3",
        notebookId: "notes-general",
        title: "Done",
        body: "Body",
        categories: [],
        status: "CANCELLED",
        etag: '"2"',
      },
      notebooks,
    );
    const restored = noteFromVjournal(
      {
        id: "n-4",
        notebookId: "notes-general",
        title: "Open",
        body: "Body",
        categories: [],
        status: "FINAL",
        etag: '"3"',
      },
      notebooks,
    );
    expect(cancelled.archived).toBe(true);
    expect(restored.archived).toBe(false);
  });

  it("reads archived from the server and trusts it over a stale status", () => {
    const row = {
      id: "n-5",
      notebookId: "notes-general",
      title: "Kept",
      body: "Body",
      categories: [],
      status: null,
      etag: '"4"',
    };
    expect(noteFromVjournal({ ...row, archived: true }, notebooks).archived).toBe(true);
    expect(
      noteFromVjournal({ ...row, status: "CANCELLED", archived: false }, notebooks).archived,
    ).toBe(false);
  });

  it("lists the stored SUMMARY instead of a heading in the body", () => {
    const mapped = noteFromVjournal(
      {
        id: "n-5",
        notebookId: "notes-general",
        title: "Event",
        body: "# Other\n\nNotes",
        categories: [],
        status: null,
        etag: '"1"',
      },
      notebooks,
    );

    expect(mapped.title).toBe("Event");
    expect(noteListTitle(mapped)).toBe("Event");
  });

  it("does not invent a title from the body when SUMMARY was never set", () => {
    const mapped = noteFromVjournal(
      {
        id: "n-6",
        notebookId: "notes-general",
        title: null,
        body: "# Meeting\n\nNotes",
        categories: [],
        status: null,
        etag: '"1"',
      },
      notebooks,
    );

    expect(mapped.title).toBeUndefined();
  });
});

describe("persistNoteMarkdown", () => {
  beforeEach(() => {
    wgwFetch.mockReset();
    wgwFetch.mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({}),
    });
  });

  it("writes SUMMARY from the doc title and does not derive it from the body", async () => {
    const { persistNoteMarkdown } = await import("@/lib/api/wgw/notes-vjournal");
    await persistNoteMarkdown("n-1", "# Other\n\nNotes", '"1"', { title: "Event" });

    expect(wgwFetch).toHaveBeenCalledWith(
      "/notes/items/n-1",
      expect.objectContaining({ method: "PATCH" }),
    );
    const init = wgwFetch.mock.calls[0]?.[1] as RequestInit;
    expect(JSON.parse(String(init.body))).toEqual({ body: "# Other\n\nNotes", title: "Event" });
    expect((init.headers as Headers).get("If-Match")).toBe('"1"');
  });

  it("omits title when the doc has no title yet", async () => {
    const { persistNoteMarkdown } = await import("@/lib/api/wgw/notes-vjournal");
    await persistNoteMarkdown("n-1", "# Meeting\n\nNotes", '"1"');

    const init = wgwFetch.mock.calls[0]?.[1] as RequestInit;
    expect(JSON.parse(String(init.body))).toEqual({ body: "# Meeting\n\nNotes" });
  });
});

describe("deleteNotebook", () => {
  beforeEach(() => {
    wgwFetch.mockReset();
    wgwFetch.mockResolvedValue({ ok: true, status: 200, json: async () => ({ ok: true }) });
  });

  it("sends onDestroyRemoveContents as a query param, not a DELETE body", async () => {
    const { deleteNotebook } = await import("@/lib/api/wgw/notes-vjournal");
    await deleteNotebook("notes-scratch", { onDestroyRemoveContents: true });
    expect(wgwFetch).toHaveBeenCalledWith(
      "/notes/notebooks/notes-scratch?onDestroyRemoveContents=1",
      expect.objectContaining({ method: "DELETE" }),
    );
    const init = wgwFetch.mock.calls[0]?.[1] as RequestInit;
    expect(init.body).toBeUndefined();
  });
});
