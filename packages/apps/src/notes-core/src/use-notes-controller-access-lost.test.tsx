import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Note } from "@/lib/models/note";
import type { NotesNotebookCollection, NotesUIData } from "@/lib/models/notes-types";
import { openNoteLostWithNotebook } from "./open-note-access";
import { useNotesController } from "./use-notes-controller";

vi.mock("@/hooks/use-app-toast", () => ({
  useAppToast: () => ({
    show: vi.fn(),
    showError: vi.fn(),
    showSuccess: vi.fn(),
    dismiss: vi.fn(),
  }),
}));
vi.mock("@/hooks/use-confirm-dialog", () => ({
  useConfirmDialog: () => ({ confirmDialog: null, requestConfirm: vi.fn() }),
}));
vi.mock("@/hooks/use-is-touch", () => ({ useIsTouch: () => false }));

const general: NotesNotebookCollection = { id: "General", name: "General", scope: "personal" };
const team: NotesNotebookCollection = {
  id: "group-e2e-team",
  name: "Team",
  scope: "group",
  groupSlug: "e2e-team",
};
// Another Team's notebook with the same display name.
const otherTeam: NotesNotebookCollection = { ...team, id: "group-other", groupSlug: "other" };

function note(id: string, extra: Partial<Note> = {}): Note {
  return {
    id,
    category: "Note",
    date: "2026-11-30T10:00:00.000Z",
    excerpt: "",
    body: ["Shared text"],
    notebook: "Team",
    notebookId: team.id,
    scope: "group",
    tags: [],
    wordCount: 2,
    ...extra,
  };
}

const teamNote = note("team-note");
const personalNote = note("own-note", {
  notebook: "General",
  notebookId: undefined,
  scope: "personal",
});

function withTeam(): NotesUIData {
  return {
    notes: [teamNote, personalNote],
    notebooks: ["General"],
    tags: [],
    notebookCollections: [general, team, otherTeam],
  };
}

describe("open note that loses access (#1760)", () => {
  beforeEach(() => {
    Object.defineProperty(window, "matchMedia", {
      writable: true,
      value: vi.fn().mockImplementation((query: string) => ({
        matches: false,
        media: query,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        addListener: vi.fn(),
        removeListener: vi.fn(),
      })),
    });
  });

  it("stays open, flagged, when it leaves the list with its notebook", () => {
    const { result, rerender } = renderHook(
      ({ data }) => useNotesController({ data, initialNoteId: teamNote.id }),
      { initialProps: { data: withTeam() } },
    );
    expect(result.current.active?.id).toBe(teamNote.id);
    expect(result.current.activeAccessLost).toBe(false);

    // The list refresh after removal from the Team drops the note and its notebook.
    rerender({
      data: {
        notes: [personalNote],
        notebooks: ["General"],
        tags: [],
        notebookCollections: [general, otherTeam],
      },
    });

    expect(result.current.activeId).toBe(teamNote.id);
    expect(result.current.active?.id).toBe(teamNote.id);
    expect(result.current.activeAccessLost).toBe(true);
    expect(result.current.notes.some((item) => item.id === teamNote.id)).toBe(false);
  });

  it("closes when the note leaves but its notebook stays (deleted)", () => {
    const { result, rerender } = renderHook(
      ({ data }) => useNotesController({ data, initialNoteId: teamNote.id }),
      { initialProps: { data: withTeam() } },
    );

    rerender({ data: { ...withTeam(), notes: [personalNote] } });

    expect(result.current.activeId).toBe("");
    expect(result.current.active).toBeUndefined();
    expect(result.current.activeAccessLost).toBe(false);
  });

  it("lets go of the kept note once another note opens", () => {
    const { result, rerender } = renderHook(
      ({ data, noteId }) => useNotesController({ data, initialNoteId: noteId }),
      { initialProps: { data: withTeam(), noteId: teamNote.id } },
    );
    const lost: NotesUIData = {
      notes: [personalNote],
      notebooks: ["General"],
      tags: [],
      notebookCollections: [general],
    };
    rerender({ data: lost, noteId: teamNote.id });
    expect(result.current.activeAccessLost).toBe(true);

    act(() => {
      rerender({ data: lost, noteId: personalNote.id });
    });

    expect(result.current.active?.id).toBe(personalNote.id);
    expect(result.current.activeAccessLost).toBe(false);
  });
});

describe("openNoteLostWithNotebook", () => {
  it("matches the notebook by id, not by a shared display name", () => {
    expect(openNoteLostWithNotebook(teamNote, [general, otherTeam])).toBe(true);
    expect(openNoteLostWithNotebook(teamNote, [general, team])).toBe(false);
  });

  it("never applies to personal notes", () => {
    expect(openNoteLostWithNotebook(personalNote, [])).toBe(false);
  });

  it("covers notes shared from a notebook grant, matched by name", () => {
    const granted = note("granted", {
      scope: undefined,
      notebookId: undefined,
      notebook: "Recipes",
      sharedNotebookGrant: true,
    });
    expect(openNoteLostWithNotebook(granted, [general])).toBe(true);
    expect(openNoteLostWithNotebook(granted, [general, { id: "Recipes", name: "Recipes" }])).toBe(
      false,
    );
  });
});
