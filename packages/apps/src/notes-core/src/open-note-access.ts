import type { Note } from "@/lib/models/note";
import type { NotesNotebookCollection } from "@/lib/models/notes-types";

/**
 * The open note left the list together with its shared notebook: this account
 * lost access to it (removed from the Team, or the share ended). It was not
 * deleted, so the open tab keeps it up until its live room confirms the loss
 * and then shows "Access lost" (#1760). A note that leaves while its notebook
 * stays was deleted, and closes as before.
 */
export function openNoteLostWithNotebook(
  note: Note,
  notebooks: readonly NotesNotebookCollection[],
): boolean {
  const shared =
    note.scope === "group" || note.sharedNotebookGrant === true || note.sharedInbox === true;
  if (!shared) return false;
  // Match on the id when there is one: two notebooks can share a name.
  if (note.notebookId) return !notebooks.some((notebook) => notebook.id === note.notebookId);
  return !notebooks.some(
    (notebook) => notebook.id === note.notebook || notebook.name === note.notebook,
  );
}
