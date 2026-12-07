import { addressOf, addressText, readRangeRules } from "../model/range-rules";
import { setRangeRule } from "../model/range-rules-ops";
import type { SheetRef } from "../model/ops";
import type { SheetColumn } from "../model/view";
import { SheetsRangeValidationDialog } from "../sheets-range-validation-dialog";
import type { SheetView } from "../model/view";

const NUMERIC = new Set(["number", "currency", "percent"]);

/** Data validation of the selected range: finds (or starts) the sheet-level rule at its address. */
export function RangeValidationHost({
  target,
  sheet,
  view,
  columns,
  defs,
  onClose,
}: {
  target: { r1: number; r2: number; c1: number; c2: number };
  sheet: SheetRef;
  view: SheetView;
  columns: SheetColumn[];
  defs: Record<string, unknown>;
  onClose: () => void;
}) {
  const at = addressOf(view.colRefs, view.rowIds, target);
  if (!at) return null;
  const covered = columns.slice(target.c1, target.c2 + 1);
  const { colRefs, rowIds, rowIndex } = view;
  const cols = colRefs.map((ref, c) => ({ colId: view.colIds[c] as string, ref }));
  const { at: _at, ...rule } = readRangeRules(view.meta).find((x) => x.at === at) ?? { at };
  void _at;
  const lists = Object.entries(defs)
    .filter(([, value]) => value !== null && typeof value === "object")
    .map(([name]) => name);
  return (
    <SheetsRangeValidationDialog
      open
      rangeText={addressText(at, cols, rowIds, rowIndex)}
      validate={rule}
      numeric={covered.some((col) => NUMERIC.has(col.type ?? ""))}
      text={covered.some((col) => !NUMERIC.has(col.type ?? ""))}
      lists={lists}
      onChange={(next) => setRangeRule(sheet, at, next ?? {})}
      onClose={onClose}
    />
  );
}
