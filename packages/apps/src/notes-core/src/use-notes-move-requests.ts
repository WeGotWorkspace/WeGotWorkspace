import { useCallback } from "react";
import type { Note } from "@/lib/models/note";
import type { NotesNotebookCollection } from "@/lib/models/notes-types";
import type { NotesUILabels } from "@/notes-core/src/notes-labels";
import {
  moveNeedsConfirm,
  resolveNotebookDest,
} from "@/notes-core/src/notes-notebook-move-confirm";
import { notebookSelectionEquals } from "@/project-dialog/src/notebook-select";

type ConfirmRequest = {
  title: string;
  description: string;
  confirmLabel: string;
  cancelLabel: string;
  onConfirm: () => void;
};

/**
 * Moves that ask first only when they change who can see the notes (another Team, or
 * to/from a personal notebook). Used by the detail switcher and by sidebar drops.
 */
export function useNotesMoveRequests({
  L,
  activeId,
  archived,
  moveToNotebook,
  notebookCollections,
  notes,
  requestConfirm,
}: {
  L: NotesUILabels;
  activeId: string | null | undefined;
  archived: Record<string, boolean>;
  moveToNotebook: (ids: string[], notebook: string) => void;
  notebookCollections: readonly NotesNotebookCollection[];
  notes: readonly Note[];
  requestConfirm: (request: ConfirmRequest) => void;
}) {
  const requestMoveToNotebook = useCallback(
    (requestedIds: string[], notebook: string) => {
      const ids = requestedIds.filter((id) => !archived[id]);
      const rows = notes.filter((note) => ids.includes(note.id));
      if (rows.length === 0) return;
      const dest = resolveNotebookDest(notebookCollections, notebook);
      if (!moveNeedsConfirm(rows, dest, notebookCollections)) {
        moveToNotebook(ids, notebook);
        return;
      }
      requestConfirm({
        title: L.moveNotesTitle(rows.length),
        description: L.moveNotesDescription(rows.length, dest.name),
        confirmLabel: L.moveNoteConfirm,
        cancelLabel: L.dialogCancel,
        onConfirm: () => moveToNotebook(ids, notebook),
      });
    },
    [L, archived, moveToNotebook, notebookCollections, notes, requestConfirm],
  );

  const moveActiveNoteToNotebook = useCallback(
    (notebook: { id: string; name: string }) => {
      const active = activeId ? notes.find((note) => note.id === activeId) : undefined;
      if (!active) return;
      if (notebookSelectionEquals({ id: active.notebookId, name: active.notebook }, notebook)) {
        return;
      }
      requestMoveToNotebook([active.id], notebook.id || notebook.name);
    },
    [activeId, notes, requestMoveToNotebook],
  );

  return { requestMoveToNotebook, moveActiveNoteToNotebook };
}
