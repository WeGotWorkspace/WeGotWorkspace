// Downloads (#2444): the whole spreadsheet as Excel, the open sheet as CSV or TSV.
import { useState } from "react";
import type * as Y from "yjs";
import type { DelimitedDownloadOptions } from "@/dialogs/src/delimited-download-dialog";
import type { useAppToast } from "@/hooks/use-app-toast";
import { saveBlob } from "@/lib/files/save-blob";
import { readCellAnchors } from "@/sheets-core/src/comments/cell-comments";
import { xlsxInWorker } from "@/sheets-core/src/interop/client";
import { sheetToCsv } from "@/sheets-core/src/interop/export";
import type { SheetsLabels } from "@/sheets-core/src/sheets-labels";
import type { useSheetsBook } from "@/sheets-core/src/use-sheets-book";

type Book = ReturnType<typeof useSheetsBook>;

export function useSheetsDownloads({
  doc,
  book,
  values,
  activeId,
  sheetCount,
  title,
  labels,
  toast,
}: {
  doc: Y.Doc;
  book: Book["book"];
  values: Book["values"];
  activeId: string;
  sheetCount: number;
  /** The file's name; its extension is dropped. */
  title: string;
  labels: SheetsLabels;
  toast: ReturnType<typeof useAppToast>;
}) {
  const baseName = title.replace(/\.[^.]+$/, "").trim() || labels.untitled;
  const downloadXlsx = () => {
    toast.show(labels.exportingXlsx);
    void xlsxInWorker(doc)
      .then((bytes) => {
        saveBlob(
          new Blob([bytes as BlobPart], {
            type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
          }),
          `${baseName}.xlsx`,
        );
        // Comments live next to the file (YCSV §3.8), so Excel does not get them: say so.
        const comments = readCellAnchors(doc).size;
        if (comments > 0) toast.show(labels.exportLeavesComments(comments));
      })
      .catch(() => toast.showError(labels.exportFailed));
  };
  // CSV / TSV download (one sheet): a dialog picks the separator, decimal mark and BOM.
  const [csvOpen, setCsvOpen] = useState(false);
  const downloadCsv = (options: DelimitedDownloadOptions) => {
    if (!activeId) return;
    const text = sheetToCsv(
      doc,
      activeId,
      (sheetId, ref, rowId) => values.formulaValue(sheetId, ref, rowId),
      options,
    );
    const sheetName = book.view(activeId)?.name ?? "";
    const suffix = sheetCount > 1 && sheetName ? ` - ${sheetName}` : "";
    const tsv = options.delimiter === "\t";
    saveBlob(
      new Blob([text], {
        type: tsv ? "text/tab-separated-values;charset=utf-8" : "text/csv;charset=utf-8",
      }),
      `${baseName}${suffix}.${tsv ? "tsv" : "csv"}`,
    );
  };
  return { downloadXlsx, downloadCsv, csvOpen, setCsvOpen };
}
