import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { notesMockAdapter } from "@/lib/adapters/mock/notes-mock-adapter";
import { createNotesAppBootstrap } from "@/lib/api/mock/notes-bootstrap";
import type { Note } from "@/lib/models/note";
import type { NotesNotebookCollection } from "@/lib/models/notes-types";
import { defaultNotesLabels } from "@/notes-core/src/notes-labels";
import { NotesWorkspace } from "@/notes-core/src/notes-workspace";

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
vi.mock("@tanstack/react-router", async () => {
  const actual =
    await vi.importActual<typeof import("@tanstack/react-router")>("@tanstack/react-router");
  return {
    ...actual,
    useRouterState: (opts?: {
      select?: (state: { location: { pathname: string } }) => unknown;
    }) => {
      const state = { location: { pathname: "/notes/all/team-note" } };
      return opts?.select ? opts.select(state) : state;
    },
    useNavigate: () => vi.fn(),
  };
});

const team: NotesNotebookCollection = {
  id: "group-e2e-team",
  name: "Team",
  scope: "group",
  groupSlug: "e2e-team",
};
const teamNote: Note = {
  id: "team-note",
  category: "Note",
  title: "Plan",
  date: "2026-11-30T10:00:00.000Z",
  excerpt: "",
  body: ["Shared text"],
  notebook: "Team",
  notebookId: team.id,
  scope: "group",
  tags: [],
  wordCount: 2,
};

function bootstrap(withTeam: boolean) {
  const seed = notesMockAdapter.getSeedData();
  const own: NotesNotebookCollection[] = seed.notebooks.map((name) => ({
    id: name,
    name,
    scope: "personal",
  }));
  return createNotesAppBootstrap({
    data: {
      ...seed,
      notes: withTeam ? [teamNote, ...seed.notes] : seed.notes,
      notebookCollections: withTeam ? [...own, team] : own,
    },
  });
}

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal(
    "matchMedia",
    vi.fn().mockImplementation((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      addEventListener: vi.fn(),
      removeListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("an open Team note after removal from the Team (#1760)", () => {
  it("shows Access lost instead of falling back to Select a note", () => {
    const props = { listLoading: false, initialView: "all", initialNoteId: teamNote.id };
    const { rerender } = render(
      <NotesWorkspace {...bootstrap(true)} {...props} bootstrapRevision={1} />,
    );
    const pane = screen.getByRole("main");
    expect(within(pane).queryByText(defaultNotesLabels.accessLostMessage)).toBeNull();

    // The list refresh lands before any room verdict: note and notebook are gone.
    rerender(<NotesWorkspace {...bootstrap(false)} {...props} bootstrapRevision={2} />);

    expect(within(pane).queryByText(defaultNotesLabels.emptyDetail)).toBeNull();
    expect(within(pane).getByText(defaultNotesLabels.accessLostTitle)).toBeTruthy();
    expect(within(pane).getByText(defaultNotesLabels.accessLostMessage)).toBeTruthy();
    const title = within(pane).getByLabelText(defaultNotesLabels.titlePlaceholder);
    expect(title.hasAttribute("readonly")).toBe(true);
  });
});
