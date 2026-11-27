import { useCallback, useState } from "react";
import type { CellPosition } from "@/sheets-core/src/model/workbook-types";

export type CellEditorState = {
  position: CellPosition;
  draft: string;
  /** Where typing happens: in the cell, or in the formula bar's input. */
  surface: "cell" | "formula-bar";
};

export type CellEditorApi = {
  editing: CellEditorState | null;
  /** Start editing `position`; `initial` replaces the content (typing a key on a cell). */
  start: (
    position: CellPosition,
    raw: string,
    surface?: CellEditorState["surface"],
    initial?: string,
  ) => void;
  setDraft: (draft: string) => void;
  /** Write the draft; returns the position that was edited, or null when nothing was open. */
  commit: () => CellPosition | null;
  cancel: () => void;
};

/**
 * One open edit at a time, shared by the cell and the formula bar so both show the same
 * draft. The editor input exists only while editing (a11y decision: roving focus on the
 * gridcell, no hidden input).
 */
export function useCellEditor(
  onCommit: (position: CellPosition, raw: string) => void,
): CellEditorApi {
  const [editing, setEditing] = useState<CellEditorState | null>(null);

  const start = useCallback<CellEditorApi["start"]>((position, raw, surface = "cell", initial) => {
    setEditing({ position, draft: initial ?? raw, surface });
  }, []);

  const setDraft = useCallback((draft: string) => {
    setEditing((current) => (current ? { ...current, draft } : current));
  }, []);

  const commit = useCallback(() => {
    if (!editing) return null;
    onCommit(editing.position, editing.draft);
    setEditing(null);
    return editing.position;
  }, [editing, onCommit]);

  const cancel = useCallback(() => setEditing(null), []);

  return { editing, start, setDraft, commit, cancel };
}
