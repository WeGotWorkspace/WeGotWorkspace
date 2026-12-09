import { useRef } from "react";
import type { Workbook } from "@/sheets-core/src/model/view";
import type { Cell } from "@/sheets-core/src/grid/selection";
import { resolveReportCell, type ReportSheet } from "./report-cell";

type Options = {
  book: Workbook;
  ids: readonly string[];
  /** True when the grid of the active sheet is the mounted page. */
  gridActiveFor: (sheetId: string) => boolean;
  selectCell: (sheetId: string, cell: Cell) => void;
};

/** Resolves import report addresses to cells and moves the selection there. */
export function useReportGoTo({ book, ids, gridActiveFor, selectCell }: Options) {
  /** Selects a cell of the mounted grid (the grid owns its selection once it is mounted). */
  const goToRef = useRef<((cell: Cell) => void) | null>(null);
  const sheets = (): ReportSheet[] =>
    ids.map((id) => {
      const view = book.view(id);
      return {
        id,
        name: view?.name ?? id,
        ref: view?.ref ?? id,
        header: view?.meta.get("header") !== false,
        rows: view?.rowIds.length ?? 0,
        cols: view?.colIds.length ?? 0,
      };
    });
  const canGoTo = (address: string) => resolveReportCell(address, sheets()) !== null;
  const goTo = (address: string) => {
    const at = resolveReportCell(address, sheets());
    if (!at) return;
    const cell = { r: at.r, c: at.c };
    if (gridActiveFor(at.sheetId)) goToRef.current?.(cell);
    else selectCell(at.sheetId, cell);
  };
  return { goToRef, canGoTo, goTo };
}
