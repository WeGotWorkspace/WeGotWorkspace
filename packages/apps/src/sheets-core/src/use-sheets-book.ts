import { useSyncExternalStore } from "react";
import type * as Y from "yjs";
import { createSheetUndoManager } from "@/sheets-core/src/collab/undo";
import { createValueSource, type EngineMode } from "@/sheets-core/src/engine/host";
import { Workbook } from "@/sheets-core/src/model/view";
import { useOwned } from "@/sheets-core/src/use-owned";

/**
 * Per workbook, not per sheet (from the spike's WorkbookView): the read cache, one value
 * source for all sheets (cross-sheet refs) and the person's UndoManager (one stack across
 * sheets). Re-renders on every doc transaction.
 */
export function useSheetsBook(doc: Y.Doc, engine: EngineMode = "main") {
  const book = useOwned(() => new Workbook(doc), [doc]);
  const values = useOwned(() => createValueSource(doc, engine), [doc, engine]);
  const undo = useOwned(() => createSheetUndoManager(doc), [doc]);
  const version = useSyncExternalStore(book.subscribe, book.getVersion);
  return { book, values, undo, version };
}
