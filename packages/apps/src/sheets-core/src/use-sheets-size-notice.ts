import { useMemo } from "react";
import type { Notice } from "@/notice-bar/src/notice-bar";
import type { Workbook } from "@/sheets-core/src/model/view";
import type { SheetsLabels } from "@/sheets-core/src/sheets-labels";

/** Spec decision 11: v1 is built for ~250k cells; it warns from ~150k. */
const SIZE_WARN_CELLS = 150_000;
const SIZE_LIMIT_CELLS = 250_000;

/** v1 saves the whole state, so big books warn before they stop saving (spec §2). */
export function useSheetsSizeNotice(
  book: Workbook,
  ids: readonly string[],
  version: number,
  labels: SheetsLabels,
): Notice | null {
  const cells = useMemo(
    () =>
      ids.reduce((sum, id) => {
        const sheetView = book.view(id);
        return sum + (sheetView ? sheetView.rowIds.length * sheetView.colIds.length : 0);
      }, 0),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `version` changes on each doc edit.
    [book, version],
  );
  if (cells < SIZE_WARN_CELLS) return null;
  const over = cells >= SIZE_LIMIT_CELLS;
  return {
    id: "sheets:size",
    tone: over ? "error" : "info",
    title: over
      ? labels.sizeOverLimit(cells.toLocaleString())
      : labels.sizeLarge(cells.toLocaleString()),
  };
}
