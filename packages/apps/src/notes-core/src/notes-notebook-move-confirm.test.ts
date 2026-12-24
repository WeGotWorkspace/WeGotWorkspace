import { describe, expect, it } from "vitest";
import type { NotesNotebookCollection } from "@/lib/models/notes-types";
import { moveChangesWhoCanSee, moveNeedsConfirm, notePlace } from "./notes-notebook-move-confirm";

const teamA = { scope: "group", groupSlug: "team-a" } as const;
const teamB = { scope: "group", groupSlug: "team-b" } as const;
const personal = { scope: "personal", groupSlug: null } as const;

describe("moveChangesWhoCanSee", () => {
  it("is false within the same Team (another Project is only a filter)", () => {
    expect(moveChangesWhoCanSee(teamA, teamA)).toBe(false);
  });
  it("is true across Teams", () => {
    expect(moveChangesWhoCanSee(teamA, teamB)).toBe(true);
  });
  it("is true to and from a personal notebook", () => {
    expect(moveChangesWhoCanSee(personal, teamA)).toBe(true);
    expect(moveChangesWhoCanSee(teamA, personal)).toBe(true);
  });
  it("is false between personal notebooks", () => {
    expect(moveChangesWhoCanSee(personal, personal)).toBe(false);
  });
  it("is true from a private personal notebook to an inbound share", () => {
    const inbound = { id: "bob", scope: "personal", groupSlug: null, isSharee: true } as const;
    expect(moveChangesWhoCanSee({ id: "drafts", ...personal }, inbound)).toBe(true);
  });
  it("is true from a notebook shared with others to a private one", () => {
    const shared = { id: "s1", ...personal, shareWith: { alice: { mayReadItems: true } } };
    expect(moveChangesWhoCanSee(shared as never, { id: "p1", ...personal })).toBe(true);
  });
  it("is true from a Team notebook shared outside the Team to an unshared one", () => {
    const shared = { id: "a1", ...teamA, shareWith: { carol: { mayReadItems: true } } };
    expect(moveChangesWhoCanSee(shared as never, { id: "a2", ...teamA })).toBe(true);
    expect(moveChangesWhoCanSee({ id: "a2", ...teamA }, shared as never)).toBe(true);
  });
  it("is true from an inbound share of a Team notebook to an unshared Project", () => {
    const inbound = { id: "a1", ...teamA, isSharee: true };
    expect(moveChangesWhoCanSee(inbound, { id: "a2", ...teamA })).toBe(true);
  });
  it("is false between two unshared Projects of one Team", () => {
    expect(moveChangesWhoCanSee({ id: "a1", ...teamA }, { id: "a2", ...teamA })).toBe(false);
  });
});

describe("moveNeedsConfirm", () => {
  const collections: NotesNotebookCollection[] = [
    { id: "a1", name: "A1", ...teamA, projectId: "p1" },
    { id: "a2", name: "A2", ...teamA, projectId: "p2" },
    { id: "b1", name: "B1", ...teamB },
  ];
  const noteIn = (notebookId: string) => ({ notebookId, notebook: notebookId });

  it("skips the confirm for other Project, same Team", () => {
    expect(moveNeedsConfirm([noteIn("a1")], collections[1], collections)).toBe(false);
  });
  it("asks when any dragged note changes Team", () => {
    expect(moveNeedsConfirm([noteIn("a1"), noteIn("b1")], collections[1], collections)).toBe(true);
  });
  it("falls back to the note's own Team when its notebook is not loaded", () => {
    expect(notePlace({ notebookId: "gone", notebook: "gone", ...teamB }, collections)).toEqual(
      teamB,
    );
  });
});
