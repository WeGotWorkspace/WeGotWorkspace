import type { Note } from "@/lib/models/note";
import type { NotesNotebookCollection } from "@/lib/models/notes-types";

/**
 * Who can see a notebook is decided by its Team (ACL); a Project is only a filter.
 * A Team notebook is keyed by its group slug. Unshared personal notebooks share one key;
 * a shared personal notebook (inbound or outbound) has its own audience, so its own key.
 */
type NotebookPlace = Pick<NotesNotebookCollection, "scope" | "groupSlug"> &
  Partial<Pick<NotesNotebookCollection, "id" | "isSharee" | "shareWith">>;

function teamKey(place: NotebookPlace | null | undefined): string {
  if (place?.scope === "group" && place.groupSlug) return `team:${place.groupSlug}`;
  const shared =
    place?.isSharee === true ||
    Object.values(place?.shareWith ?? {}).some((grant) => grant != null);
  return shared && place?.id ? `notebook:${place.id}` : "personal";
}

/**
 * Moving to another Project in the same Team changes nothing about who sees the note,
 * so it needs no confirm. A different Team, or going to or from a personal notebook, does.
 * One rule for the detail switcher and for dragging notes onto the sidebar.
 */
export function moveChangesWhoCanSee(
  from: NotebookPlace | null | undefined,
  to: NotebookPlace | null | undefined,
): boolean {
  return teamKey(from) !== teamKey(to);
}

/** The place a note sits in now: its notebook collection, else what the note itself carries. */
export function notePlace(
  note: Pick<Note, "notebookId" | "notebook" | "scope" | "groupSlug">,
  collections: readonly NotesNotebookCollection[],
): NotebookPlace {
  const collection = collections.find((item) =>
    note.notebookId ? item.id === note.notebookId : item.name === note.notebook,
  );
  return collection ?? { scope: note.scope, groupSlug: note.groupSlug };
}

/** True when moving any of these notes to `target` changes who can see it. */
export function moveNeedsConfirm(
  notes: readonly Pick<Note, "notebookId" | "notebook" | "scope" | "groupSlug">[],
  target: NotebookPlace | null | undefined,
  collections: readonly NotesNotebookCollection[],
): boolean {
  return notes.some((note) => moveChangesWhoCanSee(notePlace(note, collections), target));
}

/** The destination notebook for an id or a name; an unknown key stands for itself. */
export function resolveNotebookDest(
  collections: readonly NotesNotebookCollection[],
  key: string,
): NotesNotebookCollection {
  return (
    collections.find((item) => item.id === key) ??
    collections.find((item) => item.name === key) ?? { id: key, name: key }
  );
}
