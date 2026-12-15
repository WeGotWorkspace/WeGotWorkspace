import type * as Y from "yjs";
import { VERSION_RESTORE_ORIGIN } from "./types";

type StackEvent = { stackItem: unknown; origin: unknown; type: "undo" | "redo" };

/** The armed watch per undo manager: a new restore replaces the previous one. */
const armed = new WeakMap<Y.UndoManager, () => void>();

/**
 * The Undo of a version restore (Epic #2399, the "Restored" toast): arm it right before the
 * restore and `seal()` it once the restore is done, so a later edit starts a step of its own
 * (the editor's own follow-ups to the restore, such as a re-render, stay in the restore's
 * step). `undo()` steps back only the restore's step; once the person has edited after the
 * restore, that step is no longer on top and `undo()` returns false instead of undoing
 * their edit.
 */
export function armRestoreUndo(
  manager: Y.UndoManager | null,
  undoStep: () => boolean = () => {
    manager?.undo();
    return true;
  },
): {
  seal: () => void;
  undo: () => boolean;
} {
  if (!manager) return { seal: () => undefined, undo: () => false };
  armed.get(manager)?.();
  // The restore is a step of its own, not merged into typing just before it.
  manager.stopCapturing();
  let step: unknown = null;
  const onAdded = (event: StackEvent) => {
    if (event.type === "undo" && event.origin === VERSION_RESTORE_ORIGIN) step = event.stackItem;
  };
  const dispose = () => {
    manager.off("stack-item-added", onAdded);
    if (armed.get(manager) === dispose) armed.delete(manager);
  };
  manager.on("stack-item-added", onAdded);
  armed.set(manager, dispose);
  return {
    seal: () => manager.stopCapturing(),
    undo: () => {
      const top = manager.undoStack[manager.undoStack.length - 1];
      if (step === null || top !== step) return false;
      const undone = undoStep();
      dispose();
      return undone;
    },
  };
}
