import { useCallback, useEffect, useRef } from "react";
import type * as Y from "yjs";
import { useAppToast } from "@/hooks/use-app-toast";
import { isCsvMode } from "@/sheets-core/src/model/csv-mode";
import { columnNamesShown } from "@/sheets-core/src/model/header-row";
import { sheetIds } from "@/sheets-core/src/model/workbook";
import type { SheetsLabels } from "@/sheets-core/src/sheets-labels";

/** Long enough to read. */
const NOTICE_MS = 10_000;

/**
 * #2491: tells what Sheets guessed about row 1. Notice only, no button.
 * - opening a plain CSV: "First row used as column names / as data";
 * - a paste from outside into an empty sheet whose first row looks like names.
 * Changing it is done in Sheet settings (and the row and column menus).
 */
export function useSheetsHeaderOffer(
  doc: Y.Doc,
  labels: SheetsLabels,
  readOnly: boolean,
): { onPasteHeader: () => void } {
  const toast = useAppToast();
  const notify = useCallback(
    (title: string) => toast.show(title, { duration: NOTICE_MS }),
    [toast],
  );
  const shown = useRef<Y.Doc | null>(null);
  useEffect(() => {
    if (readOnly || shown.current === doc || !isCsvMode(doc)) return;
    const first = sheetIds(doc)[0];
    if (!first) return;
    shown.current = doc;
    const on = columnNamesShown({ doc, id: first });
    notify(labels.headerDetected(on));
  }, [doc, labels, notify, readOnly]);
  return { onPasteHeader: () => notify(labels.headerPasted) };
}
