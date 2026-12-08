import { useCallback, useEffect, useState } from "react";
import type * as Y from "yjs";
import { guardedUndo } from "@/sheets-core/src/collab/undo";

/**
 * Undo and redo for the format bar, on the same Y.UndoManager as Ctrl/Cmd+Z in the grid
 * (so a step of another sheet still switches to its tab). The flags follow the stacks.
 */
export function useSheetsHistory(doc: Y.Doc, undo: Y.UndoManager, onDropped?: () => void) {
  const read = () => ({ canUndo: undo.canUndo(), canRedo: undo.canRedo() });
  const [flags, setFlags] = useState(read);
  useEffect(() => {
    const sync = () => {
      const next = { canUndo: undo.canUndo(), canRedo: undo.canRedo() };
      setFlags((prev) =>
        prev.canUndo === next.canUndo && prev.canRedo === next.canRedo ? prev : next,
      );
    };
    sync();
    for (const event of ["stack-item-added", "stack-item-popped", "stack-cleared"] as const)
      undo.on(event, sync);
    return () => {
      for (const event of ["stack-item-added", "stack-item-popped", "stack-cleared"] as const)
        undo.off(event, sync);
    };
  }, [undo]);
  const onUndo = useCallback(() => {
    const result = guardedUndo(doc, undo);
    // A dropped stale step pops the stack without an event: re-read the flags here.
    setFlags({ canUndo: undo.canUndo(), canRedo: undo.canRedo() });
    if (result === "dropped") onDropped?.();
  }, [doc, undo, onDropped]);
  const onRedo = useCallback(() => {
    undo.redo();
  }, [undo]);
  return { ...flags, onUndo, onRedo };
}
