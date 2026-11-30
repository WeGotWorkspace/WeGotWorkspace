import { useEffect, useRef, useState, type ReactNode } from "react";
import type * as Y from "yjs";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/ui/alert-dialog";
import { isCsvMode, ycsvOnlyChange, type YcsvOnlyFeature } from "@/sheets-core/src/model/csv-mode";
import { docToYcsv } from "@/sheets-core/src/model/file";
import type { SheetsLabels } from "@/sheets-core/src/sheets-labels";

type Options = {
  doc: Y.Doc;
  undo: Y.UndoManager;
  /** The host saves the spreadsheet as `.ycsv` (a copy next to the CSV) and opens it. */
  onSaveAsYcsv?: (ycsvText: string) => void;
  labels: SheetsLabels;
};

/**
 * Spec §2.4 for a `.csv`: the first YCSV-only change (a formula, a format, a second
 * sheet, …) asks "save as .ycsv or keep CSV". Keep CSV undoes the change; Save as
 * .ycsv hands the host the spreadsheet with the change and undoes it in the CSV.
 * Off without `onSaveAsYcsv` (stories, `.ycsv` files).
 */
export function useSheetsCsvGuard({ doc, undo, onSaveAsYcsv, labels }: Options): {
  csv: boolean;
  dialog: ReactNode;
} {
  const csv = isCsvMode(doc);
  const [feature, setFeature] = useState<YcsvOnlyFeature | null>(null);
  const active = csv && Boolean(onSaveAsYcsv);

  useEffect(() => {
    if (!active) return undefined;
    const onTransaction = (tr: Y.Transaction) => {
      const found = ycsvOnlyChange(tr, doc);
      if (found) setFeature((open) => open ?? found);
    };
    doc.on("afterTransaction", onTransaction);
    return () => doc.off("afterTransaction", onTransaction);
  }, [active, doc]);

  // The buttons close the dialog too (onOpenChange): one answer, one undo.
  const answered = useRef(false);
  useEffect(() => {
    if (feature !== null) answered.current = false;
  }, [feature]);
  const answer = (save: boolean) => {
    if (answered.current) return;
    answered.current = true;
    const text = save ? docToYcsv(doc) : null;
    undo.undo();
    setFeature(null);
    if (text !== null) onSaveAsYcsv?.(text);
  };
  const keepCsv = () => answer(false);
  const saveAsYcsv = () => answer(true);

  const dialog = (
    <AlertDialog open={feature !== null} onOpenChange={(open) => !open && keepCsv()}>
      <AlertDialogContent className="sheets-dialog-surface">
        <AlertDialogHeader>
          <AlertDialogTitle>{labels.csvGuardTitle}</AlertDialogTitle>
          <AlertDialogDescription>
            {labels.csvGuardDescription(feature ?? "setting")}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel onClick={keepCsv}>{labels.csvGuardKeep}</AlertDialogCancel>
          <AlertDialogAction onClick={saveAsYcsv}>{labels.csvGuardSave}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
  return { csv, dialog };
}
