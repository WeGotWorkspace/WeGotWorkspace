import { useCallback, useEffect, useRef } from "react";
import type * as Y from "yjs";
import { useAppToast } from "@/hooks/use-app-toast";
import { isCsvMode } from "@/sheets-core/src/model/csv-mode";
import { columnNamesShown, setColumnNamesRow } from "@/sheets-core/src/model/header-row";
import { sheetIds } from "@/sheets-core/src/model/workbook";
import type { SheetsLabels } from "@/sheets-core/src/sheets-labels";

/** Long enough to read and reach the button. */
const OFFER_MS = 10_000;

/**
 * #2491: what Sheets guessed about row 1, with one button to choose the other way.
 * - opening a plain CSV: "First row used as column names / as data";
 * - a paste from outside into an empty sheet whose first row looks like names.
 * The switch itself stays in Sheet settings (and the row and column menus).
 */
export function useSheetsHeaderOffer(
  doc: Y.Doc,
  labels: SheetsLabels,
  readOnly: boolean,
): { onPasteHeader: (sheetId: string) => void } {
  const toast = useAppToast();
  const offer = useCallback(
    (sheetId: string, title: string, on: boolean) => {
      toast.show(title, {
        duration: OFFER_MS,
        canRetry: true,
        retryLabel: on ? labels.headerUseAsNames : labels.headerUseAsRow,
        onRetry: () => {
          const done = setColumnNamesRow({ doc, id: sheetId }, on);
          toast.show(
            !done ? labels.headerRowFormula : on ? labels.headerRowOn : labels.headerRowOff,
          );
        },
      });
    },
    [doc, labels, toast],
  );
  const shown = useRef<Y.Doc | null>(null);
  useEffect(() => {
    if (readOnly || shown.current === doc || !isCsvMode(doc)) return;
    const first = sheetIds(doc)[0];
    if (!first) return;
    shown.current = doc;
    const on = columnNamesShown({ doc, id: first });
    offer(first, labels.headerDetected(on), !on);
  }, [doc, labels, offer, readOnly]);
  return { onPasteHeader: (sheetId) => offer(sheetId, labels.headerPasted, true) };
}
