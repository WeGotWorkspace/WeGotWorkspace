import { useMemo, useState, type RefObject } from "react";
import type * as Y from "yjs";
import { Button } from "@/button/src/button";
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
import { lastRange, type Selection } from "@/sheets-core/src/grid/selection";
import {
  expandToMerges,
  intersects,
  mergeCells,
  mergeCellsByIds,
  mergeLoss,
  rangeIds,
  unmergeCells,
  type MergeIds,
} from "@/sheets-core/src/model/merges";
import type { SheetView } from "@/sheets-core/src/model/view";
import { sheetsLabels, type SheetsLabels } from "@/sheets-core/src/sheets-labels";

/** What the format bar and the cell menu need to merge or split the selection. */
export type SheetsMerge = {
  /** The selection holds a merge: the command splits it. */
  merged: boolean;
  /** The selection is more than one cell, or holds a merge. */
  enabled: boolean;
  /** Merge, or split when the selection holds a merge. Asks first when cells would be cleared. */
  toggle: () => void;
  /** The confirmation; render it once next to the grid. */
  dialog: React.ReactNode;
  /** The cell-menu entry (empty when merging is not possible). */
  menuItems: { id: string; label: string; onSelect: () => void }[];
};

/**
 * Merge cells (issue #2661): the top-left value stays; when other cells hold values the person
 * confirms first, since they are cleared (YCSV §3.8). Splitting needs no question: the cells
 * stay and the formerly hidden ones are empty.
 */
export function useSheetsMerge(
  doc: Y.Doc,
  view: SheetView,
  selection: Selection,
  readOnly: boolean,
  labels: SheetsLabels = sheetsLabels,
  /** The grid's host: the keyboard goes back to it (so Cmd+Z right after a click undoes the merge). */
  host?: RefObject<HTMLElement | null>,
): SheetsMerge {
  const refocus = () => {
    window.setTimeout(
      () => host?.current?.querySelector<HTMLElement>('[data-testid="focus-cell"]')?.focus(),
      0,
    );
  };
  const sheet = useMemo(() => ({ doc, id: view.id }), [doc, view.id]);
  const [pending, setPending] = useState<{ ids: MergeIds; loss: number } | null>(null);
  const merges = view.merges;
  const range = lastRange(selection);
  const whole = expandToMerges(range, merges);
  const merged = merges.some((m) => intersects(m, whole));
  const enabled = !readOnly && (merged || range.r1 !== range.r2 || range.c1 !== range.c2);

  const toggle = () => {
    if (!enabled) return;
    if (merged) {
      unmergeCells(sheet, selection.ranges);
      refocus();
      return;
    }
    const loss = mergeLoss(sheet, whole);
    if (loss > 0) {
      // By id: a peer may insert or delete rows or columns before the person confirms.
      const ids = rangeIds(sheet, whole);
      if (ids) setPending({ ids, loss });
    } else {
      mergeCells(sheet, whole);
      refocus();
    }
  };

  const dialog = (
    <AlertDialog open={pending !== null} onOpenChange={(open) => !open && setPending(null)}>
      <AlertDialogContent
        onCloseAutoFocus={(event) => {
          // Back to the grid, not to the button that opened the question.
          event.preventDefault();
          refocus();
        }}
      >
        <AlertDialogHeader>
          <AlertDialogTitle>{labels.mergeTitle}</AlertDialogTitle>
          <AlertDialogDescription>
            {pending ? labels.mergeDescription(pending.loss) : ""}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{labels.cancel}</AlertDialogCancel>
          <AlertDialogAction asChild>
            <Button
              label={labels.mergeConfirm}
              onClick={() => {
                if (pending) mergeCellsByIds(sheet, pending.ids);
                setPending(null);
              }}
            />
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
  const menuItems = enabled
    ? [
        {
          id: "merge-cells",
          label: merged ? labels.unmergeCells : labels.mergeCells,
          onSelect: toggle,
        },
      ]
    : [];
  return { merged, enabled, toggle, dialog, menuItems };
}
