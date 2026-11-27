import { useEffect, useState, type KeyboardEvent } from "react";
import { Input } from "@/ui/input";
import { parseCellName, rangeName } from "@/sheets-core/src/model/cell-refs";
import type { CellPosition, Sheet } from "@/sheets-core/src/model/workbook-types";
import { sheetsLabels, type SheetsLabels } from "@/sheets-core/src/sheets-labels";
import type { CellEditorApi } from "./use-cell-editor";
import type { SheetSelectionApi } from "./use-sheet-selection";
import "./formula-bar.css";

export type FormulaBarProps = {
  sheet: Sheet;
  selection: SheetSelectionApi;
  editor: CellEditorApi;
  /** After a commit, cancel or jump: hand focus back to the grid. */
  onReturnToGrid: () => void;
  labels?: SheetsLabels;
};

/**
 * The name box and the cell's raw contents (formula text, not the value). Typing in
 * the contents field edits the active cell through the shared editor, so the cell and
 * the bar show the same draft. Enter writes, Escape cancels.
 */
export function FormulaBar({
  sheet,
  selection,
  editor,
  onReturnToGrid,
  labels = sheetsLabels,
}: FormulaBarProps) {
  const { active } = selection.selection;
  const name = rangeName(sheet, selection.range);
  const [nameDraft, setNameDraft] = useState(name);
  useEffect(() => setNameDraft(name), [name]);

  const raw = sheet.rows[active.row - 1]?.[active.col] ?? "";
  const editingHere = editor.editing !== null;
  const value = editingHere ? editor.editing!.draft : raw;

  const onNameKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter") {
      event.preventDefault();
      const target: CellPosition | null = parseCellName(sheet, nameDraft);
      if (target) {
        selection.select(target);
        onReturnToGrid();
      } else {
        setNameDraft(name);
      }
    } else if (event.key === "Escape") {
      setNameDraft(name);
      onReturnToGrid();
    }
  };

  const onValueKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter") {
      event.preventDefault();
      editor.commit();
      selection.move(event.shiftKey ? -1 : 1, 0);
      onReturnToGrid();
    } else if (event.key === "Escape") {
      event.preventDefault();
      editor.cancel();
      onReturnToGrid();
    }
  };

  return (
    <div className="formula-bar" role="group" aria-label={labels.formulaBar}>
      <Input
        className="formula-bar__name"
        aria-label={labels.nameBox}
        title={labels.nameBoxDescription}
        value={nameDraft}
        spellCheck={false}
        onChange={(event) => setNameDraft(event.target.value)}
        onFocus={(event) => event.target.select()}
        onKeyDown={onNameKeyDown}
      />
      <span className="formula-bar__fx" aria-hidden>
        fx
      </span>
      <Input
        className="formula-bar__value"
        aria-label={labels.formulaInput}
        value={value}
        spellCheck={false}
        onFocus={() => {
          if (!editor.editing) editor.start(active, raw, "formula-bar");
        }}
        onChange={(event) => {
          if (!editor.editing) editor.start(active, raw, "formula-bar", event.target.value);
          else editor.setDraft(event.target.value);
        }}
        onBlur={() => {
          if (editor.editing?.surface === "formula-bar") editor.commit();
        }}
        onKeyDown={onValueKeyDown}
      />
    </div>
  );
}
