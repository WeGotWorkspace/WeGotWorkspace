import { useEffect, useRef } from "react";
import type * as Y from "yjs";
import { Workbook } from "@/sheets-core/src/model/view";
import {
  finishNote,
  importedNoteBody,
  pendingNotes,
  type PendingNote,
} from "@/sheets-core/src/comments/imported-notes";

/**
 * Turns the file's `notes` (YCSV §3.8) into comments, once: for each note still in the file, the
 * first comment of a new thread, then the note leaves the file. Only people who can comment do
 * it, and only once the file's content is in the doc.
 */
export function useImportedNotes({
  doc,
  ready,
  canComment,
  createThread,
}: {
  doc: Y.Doc | null;
  ready: boolean;
  canComment: boolean;
  createThread: (anchorText: string, body: string) => Promise<string | null>;
}): void {
  // Lives as long as the hook: a re-run of the effect must not post a note whose create is in flight.
  const busy = useRef(new Set<string>());
  useEffect(() => {
    if (!doc || !ready || !canComment) return;
    const book = new Workbook(doc);
    const convert = (note: PendingNote) => {
      const id = `${note.sheetId}:${note.key}`;
      if (busy.current.has(id)) return;
      busy.current.add(id);
      createThread(note.label, importedNoteBody(note.text))
        .then((threadId) => {
          if (threadId) finishNote(doc, note, threadId);
        })
        .catch(() => undefined) // The note stays in the file; the next change tries again.
        .finally(() => busy.current.delete(id));
    };
    const run = () => pendingNotes(doc, book).forEach(convert);
    run();
    doc.on("afterTransaction", run);
    return () => {
      doc.off("afterTransaction", run);
      book.destroy();
    };
  }, [canComment, createThread, doc, ready]);
}
