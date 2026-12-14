import * as Y from "yjs";
import { VERSION_RESTORE_ORIGIN } from "@/lib/versions/types";
import { LOCAL, undoScope } from "../model/workbook";

/** The person's manager per open doc: the version history's Undo toast steps it back. */
const managers = new WeakMap<Y.Doc, Y.UndoManager>();

/**
 * Per-user undo over the whole workbook (spike 5), one step per gesture (spike 6:
 * `captureTimeout: 0`, Yjs' 500 ms merge joined separate edits), with spike 9's guard.
 * One manager per person and doc, shared by every sheet tab: undo follows the person's own
 * history across tabs, and the grid switches to the step's tab (stack item meta `sheet`).
 * A version restore (origin `version-restore`, Epic #2399) runs only in the restorer's
 * browser, so it is one undo step for that person and never on anyone else's stack.
 */
export function createSheetUndoManager(doc: Y.Doc): Y.UndoManager {
  const manager = new Y.UndoManager(undoScope(doc), {
    trackedOrigins: new Set([LOCAL, VERSION_RESTORE_ORIGIN]),
    captureTimeout: 0,
  });
  managers.set(doc, manager);
  return manager;
}

/** Undoes the latest step of the open spreadsheet (a version restore's Undo toast). */
export function undoSheetStep(doc: Y.Doc): void {
  const manager = managers.get(doc);
  if (manager) guardedUndo(doc, manager);
}

/** Every `Y.Array` in the layout is an order (rows, columns, sheets). */
function isOrder(parent: unknown): boolean {
  return parent instanceof Y.Array;
}

/**
 * Spike 9: plain undo of a move restores my old order entry; if a peer moved the same row
 * since, the row jumps back over the peer's newer move. A step whose inserted order entries
 * are gone (and have no live redone copy) is stale.
 */
export function topUndoIsStaleMove(doc: Y.Doc, undo: Y.UndoManager): boolean {
  const step = undo.undoStack[undo.undoStack.length - 1];
  if (!step) return false;
  let stale = false;
  doc.transact((tr) => {
    Y.iterateDeletedStructs(tr, step.insertions, (struct) => {
      if (!(struct instanceof Y.Item) || !isOrder(struct.parent)) return;
      // A whole sheet or row created by this step and deleted by my own undo/redo chain is fine.
      let item: Y.Item = struct;
      while (item.deleted && item.redone !== null) {
        const next = Y.getItem(doc.store, item.redone);
        if (!(next instanceof Y.Item)) break;
        item = next;
      }
      if (item.deleted) stale = true;
    });
  }, "inspect");
  return stale;
}

export function guardedUndo(doc: Y.Doc, undo: Y.UndoManager): "undone" | "dropped" | "empty" {
  if (undo.undoStack.length === 0) return "empty";
  if (topUndoIsStaleMove(doc, undo)) {
    undo.undoStack.pop();
    return "dropped";
  }
  undo.undo();
  return "undone";
}
