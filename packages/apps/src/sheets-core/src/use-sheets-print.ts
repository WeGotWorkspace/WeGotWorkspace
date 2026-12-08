// Print (#2659): the more-actions entry opens the options dialog, the dialog prints.
import { useState } from "react";
import type * as Y from "yjs";
import { literal } from "@/sheets-core/src/engine/engine";
import { readCellStyles, readFreeze, readHiddenRows } from "@/sheets-core/src/model/ops";
import { partsOf, sheetsOf } from "@/sheets-core/src/model/workbook";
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
}: {
  doc: Y.Doc;
  book: Book["book"];
  values: Book["values"];
  activeId: string;
  title: string;
}) {
  const [printOpen, setPrintOpen] = useState(false);
  const html = (options: PrintOptions) => {
    const view = book.view(activeId);
    const sheetMap = sheetsOf(doc).get(activeId);
    if (!view || !sheetMap) return "";
    const freeze = readFreeze(partsOf(sheetMap).meta);
    return buildPrintHtml(
      {
        title,
        columns: view.columns,
        rowIds: view.rowIds,
        frozenRows: freeze.rows,
        value: (col, rowId) => {
          const raw = view.rawById(rowId, col.colId);
          if (raw.charCodeAt(0) !== 61) return literal(raw);
          return values.formulaValue(activeId, col.ref, rowId) ?? "";
        },
        cellStyles: readCellStyles({ doc, id: activeId }),
        hiddenRows: new Set(readHiddenRows({ doc, id: activeId })),
      },
      options,
    );
  };
  const keyOf = (options: PrintOptions): PrintKey => ({
    sheetId: activeId,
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
  return { hasHidden, printOpen, setPrintOpen, print, prepare, discard };
}
