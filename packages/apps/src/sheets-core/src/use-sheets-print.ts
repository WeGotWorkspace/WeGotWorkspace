// Print (#2659): the more-actions entry opens the options dialog, the dialog prints.
import { useState } from "react";
import type * as Y from "yjs";
import { literal } from "@/sheets-core/src/engine/engine";
import { readCellStyles, readFreeze } from "@/sheets-core/src/model/ops";
import { partsOf, sheetsOf } from "@/sheets-core/src/model/workbook";
import { buildPrintHtml, printHtml, type PrintOptions } from "@/sheets-core/src/sheets-print";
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
  const print = (options: PrintOptions) => {
    const view = book.view(activeId);
    const sheetMap = sheetsOf(doc).get(activeId);
    if (!view || !sheetMap) return;
    const freeze = readFreeze(partsOf(sheetMap).meta);
    const html = buildPrintHtml(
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
      },
      options,
    );
    void printHtml(html);
  };
  return { printOpen, setPrintOpen, print };
}
