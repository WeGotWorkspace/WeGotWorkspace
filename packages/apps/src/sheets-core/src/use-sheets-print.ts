// Print (#2659): the more-actions entry opens the options dialog, the dialog prints.
import { useState } from "react";
import type * as Y from "yjs";
import { literal } from "@/sheets-core/src/engine/engine";
import { filteredRows, isFiltering } from "@/sheets-core/src/filter/filter";
import { readSheetFilter } from "@/sheets-core/src/filter/filter-store";
import { showValue } from "@/sheets-core/src/grid/grid-shared";
import {
  readCellStyles,
  readFreeze,
  readHiddenRows,
  trailingSummaryRows,
} from "@/sheets-core/src/model/ops";
import { makeStyleContext } from "@/sheets-core/src/grid/style-formula";
import { readCellMeta } from "@/sheets-core/src/model/cell-meta-ops";
import { bookOf, partsOf, sheetsOf } from "@/sheets-core/src/model/workbook";
import {
  buildPrintHtml,
  frameBuilder,
  printSlot,
  type PrintKey,
  type PrintOptions,
} from "@/sheets-core/src/sheets-print";
import type { useSheetsBook } from "@/sheets-core/src/use-sheets-book";

type Book = ReturnType<typeof useSheetsBook>;

export function useSheetsPrint({
  doc,
  book,
  values,
  activeId,
  title,
  filterKey,
}: {
  doc: Y.Doc;
  book: Book["book"];
  values: Book["values"];
  activeId: string;
  title: string;
  filterKey?: string;
}) {
  const [printOpen, setPrintOpen] = useState(false);
  const html = (options: PrintOptions) => {
    const view = book.view(activeId);
    const sheetMap = sheetsOf(doc).get(activeId);
    if (!view || !sheetMap) return "";
    const freeze = readFreeze(partsOf(sheetMap).meta);
    const valueOf = (col: { colId: string; ref: string }, rowId: string) => {
      const raw = view.rawById(rowId, col.colId);
      if (raw.charCodeAt(0) !== 61) return literal(raw);
      return values.formulaValue(activeId, col.ref, rowId) ?? "";
    };
    const refToCol = new Map(view.columns.map((col) => [col.ref, col]));
    const lookup = {
      get(key: string) {
        const at = key.lastIndexOf("@");
        const col = refToCol.get(key.slice(0, at));
        return col ? valueOf(col, key.slice(at + 1)) : undefined;
      },
      raw(key: string) {
        const at = key.lastIndexOf("@");
        const col = refToCol.get(key.slice(0, at));
        return col ? view.rawById(key.slice(at + 1), col.colId) : "";
      },
    };
    const defs = bookOf(doc).get("defs");
    // The grid's own rule: what the cell shows is what the filter looks at; frozen rows and a
    // total row at the end are never filtered out.
    const filter = readSheetFilter(filterKey ?? "", activeId);
    const tail = view.rowIds.length - trailingSummaryRows({ doc, id: activeId }, freeze.rows);
    const filtered = isFiltering(filter)
      ? filteredRows(
          view.rowIds.length,
          view.columns.map((col) => col.colId),
          filter,
          (r, c) => {
            const col = view.columns[c]!;
            const v = valueOf(col, view.rowIds[r]!);
            return v === undefined || v === "" ? "" : showValue(v, col);
          },
          (r) => r < freeze.rows || r >= tail,
        )
      : null;
    return buildPrintHtml(
      {
        title,
        columns: view.columns,
        rowIds: view.rowIds,
        frozenRows: freeze.rows,
        value: valueOf,
        cellMeta: readCellMeta({ doc, id: activeId }),
        merges: view.merges,
        styleCtx: makeStyleContext(
          lookup,
          view.columns,
          view.rowIds.map((rowId) => ({ rowId })),
          defs && typeof defs === "object" ? (defs as Record<string, unknown>) : {},
        ),
        cellStyles: readCellStyles({ doc, id: activeId }),
        hiddenRows: new Set(readHiddenRows({ doc, id: activeId })),
        filteredRows: filtered ? new Set([...filtered].map((r) => view.rowIds[r]!)) : undefined,
      },
      options,
    );
  };
  const keyOf = (options: PrintOptions): PrintKey => ({
    sheetId: activeId,
    title,
    version: book.getVersion() + values.getVersion(),
    options,
  });
  // The frame is built ahead (dialog opens, options change) so Print can open the browser's
  // dialog inside the tap: iOS blocks `print()` after any wait.
  const prepare = (options: PrintOptions) =>
    printSlot.prepare(
      keyOf(options),
      frameBuilder(() => html(options)),
    );
  const discard = () => printSlot.discard();
  const print = (options: PrintOptions) =>
    printSlot.print(
      keyOf(options),
      frameBuilder(() => html(options)),
    );
  // Offered in the dialog only when there is something to skip.
  const hasHidden =
    printOpen &&
    (book.view(activeId)?.columns.some((col) => col.hidden) === true ||
      readHiddenRows({ doc, id: activeId }).length > 0);
  const dialogProps = {
    open: printOpen,
    onOpenChange: setPrintOpen,
    rowCount: book.view(activeId)?.rowIds.length ?? 0,
    hasHidden,
    hasFilter: printOpen && isFiltering(readSheetFilter(filterKey ?? "", activeId)),
    onPrepare: prepare,
    onDiscard: discard,
    onPrint: print,
  };
  return { dialogProps, openPrint: () => setPrintOpen(true) };
}
