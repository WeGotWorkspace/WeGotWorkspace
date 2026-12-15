// #2654: the person's filter of a sheet, as the grid needs it: which rows it hides (next to the
// rows a person hid by hand), the text each cell filters on, and the rows that are never filtered.
import { useCallback, useMemo, useRef } from "react";
import { trailingSummaryRows, type SheetRef } from "../model/ops";
import { showValue } from "../grid/grid-shared";
import type { ValueLookup } from "../grid/use-sheet-data";
import type { SheetColumn } from "../model/view";
import { filteredRows, isFiltering } from "./filter";
import { useSheetFilter } from "./filter-store";

const EMPTY_ROWS: ReadonlySet<number> = new Set();

export function useGridFilter(input: {
  filterKey: string | undefined;
  sheetId: string;
  sheet: SheetRef;
  columns: SheetColumn[];
  rows: { rowId: string }[];
  values: ValueLookup;
  rowCount: number;
  frozen: number;
  manualHiddenRows: ReadonlySet<number>;
}) {
  const { filterKey, sheetId, sheet, columns, rows, values, rowCount, frozen, manualHiddenRows } =
    input;
  const [filter, setFilter] = useSheetFilter(filterKey, sheetId);
  /** The text a cell shows, which is what the filter's value list is made of. */
  const filterText = useCallback(
    (r: number, c: number) => {
      const col = columns[c];
      const v = col && values.get(`${col.ref}@${rows[r]?.rowId ?? ""}`);
      return v === undefined || v === null || v === "" || !col ? "" : showValue(v, col);
    },
    [columns, rows, values],
  );
  /** Frozen rows and a trailing total row are never filtered out. */
  const filterKeep = useMemo(() => {
    const tail = isFiltering(filter) ? rowCount - trailingSummaryRows(sheet, frozen) : rowCount;
    return (r: number) => r < frozen || r >= tail;
  }, [filter, rowCount, sheet, frozen, rows, values]);
  const filteredOut = useMemo(
    () =>
      isFiltering(filter)
        ? filteredRows(
            rowCount,
            columns.map((col) => col.colId),
            filter,
            filterText,
            filterKeep,
          )
        : EMPTY_ROWS,
    [filter, columns, rowCount, filterText, filterKeep],
  );
  const filteredRef = useRef(filteredOut);
  filteredRef.current = filteredOut;
  const hiddenRows = useMemo(
    () =>
      filteredOut.size === 0
        ? manualHiddenRows
        : new Set<number>([...manualHiddenRows, ...filteredOut]),
    [manualHiddenRows, filteredOut],
  );
  return { filter, setFilter, filteredOut, filteredRef, filterKeep, filterText, hiddenRows };
}
