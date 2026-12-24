import { useEffect } from "react";
import type * as Y from "yjs";
import { guardedUndo } from "@/sheets-core/src/collab/undo";

/**
 * ⌘Z / ⌘⇧Z outside the grid and text fields (the settings panel, a closed menu, the body):
 * the grid answers its own keys, so this takes only what it left alone. Rule changes and
 * the other panel edits are steps of the same undo stack.
 */
export function useSheetsBodyUndo(doc: Y.Doc, undo: Y.UndoManager): void {
  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.defaultPrevented || event.altKey || event.code !== "KeyZ") return;
      const mac = /Mac|iPhone|iPad/.test(navigator.platform);
      if (!(mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey)) return;
      const target = event.target as HTMLElement | null;
      if (target?.closest("input,textarea,select,[contenteditable=true],[role=dialog]")) return;
      event.preventDefault();
      if (event.shiftKey) undo.redo();
      else if (undo.canUndo()) guardedUndo(doc, undo);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [doc, undo]);
}
