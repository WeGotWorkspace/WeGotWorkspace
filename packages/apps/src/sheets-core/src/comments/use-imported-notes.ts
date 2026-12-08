import { useEffect } from "react";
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
  useEffect(() => {
    if (!doc || !ready || !canComment) return;
    const book = new Workbook(doc);
    const busy = new Set<string>();
    const convert = (note: PendingNote) => {
      const id = `${note.sheetId}:${note.key}`;
      if (busy.has(id)) return;
      busy.add(id);
      createThread(note.label, importedNoteBody(note.text))
        .then((threadId) => {
          if (threadId) finishNote(doc, note, threadId);
        })
        .catch(() => undefined) // The note stays in the file; the next change tries again.
        .finally(() => busy.delete(id));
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
