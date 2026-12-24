import { useEffect, useRef, useState } from "react";
import type { Note } from "@/lib/models/note";
import type { NotesNotebookCollection } from "@/lib/models/notes-types";
import { openNoteLostWithNotebook } from "./open-note-access";

type UseOpenNoteArgs = {
  activeId: string;
  setActiveId: (id: string) => void;
  notes: readonly Note[];
  /** The latest bootstrap payload's notes. */
  dataNotes: readonly Note[];
  listLoading: boolean;
  notebookCollections: readonly NotesNotebookCollection[];
};

/**
 * The open note, and what happens when it leaves the list: a deleted note
 * closes; one that left with its notebook stays up flagged `activeAccessLost`
 * so its live room can report the loss (#1760).
 */
export function useOpenNote({
  activeId,
  setActiveId,
  notes,
  dataNotes,
  listLoading,
  notebookCollections,
}: UseOpenNoteArgs): { active: Note | undefined; activeAccessLost: boolean } {
  const liveActive = activeId ? notes.find((n) => n.id === activeId) : undefined;
  // The open note as last seen in the list, and the copy kept up after it left
  // the list with its notebook (access lost, see `openNoteLostWithNotebook`).
  const lastSeenActiveRef = useRef<Note | undefined>(undefined);
  if (liveActive) lastSeenActiveRef.current = liveActive;
  const [heldNote, setHeldNote] = useState<Note | undefined>(undefined);

  useEffect(() => {
    if (!activeId) return;
    // Prefer in-memory rows, but also trust the latest bootstrap payload.
    // Shell merges `data.notes` in an effect, so the first ready paint after
    // `listLoading` flips can still have empty local `notes` for one frame.
    if (
      notes.some((note) => note.id === activeId) ||
      dataNotes.some((note) => note.id === activeId)
    ) {
      return;
    }
    // Deep link / refresh: WorkspaceLiveAppShell mounts with empty placeholder
    // notes while hybrid IndexedDB + network bootstrap runs (`listLoading`).
    // Clearing activeId here would replace `/notes/all/:noteId` → `/all` before
    // local-first cache can hydrate the row.
    if (listLoading) return;
    // Its notebook left with it: access was lost, not the note. Keep it open
    // so its live room can report the loss ("Access lost") instead of the
    // pane silently falling back to "Select a note".
    const lastSeen = lastSeenActiveRef.current;
    if (lastSeen?.id === activeId && openNoteLostWithNotebook(lastSeen, notebookCollections)) {
      setHeldNote(lastSeen);
      return;
    }
    // A note keeps its id for life (the app picks it), so a missing active
    // note was deleted, not renamed.
    setActiveId("");
  }, [activeId, dataNotes, listLoading, notebookCollections, notes, setActiveId]);

  const held = !liveActive && heldNote !== undefined && heldNote.id === activeId;
  const active = liveActive ?? (held ? heldNote : undefined);

  return { active, activeAccessLost: held };
}
