import { useMemo } from "react";
import type * as Y from "yjs";
import type { DocsCommentThread } from "@/text-editor-core/docs-collab/docs-comments-types";
import type { Workbook } from "@/sheets-core/src/model/view";
import {
  placeAnchor,
  readCellAnchors,
  type CellAnchor,
  type PlacedCell,
} from "@/sheets-core/src/comments/cell-comments";
import {
  showImportedThread,
  withoutDuplicateNotes,
} from "@/sheets-core/src/comments/imported-notes";
import type { SheetsComments } from "@/sheets-core/src/comments/use-sheets-comments";

export type SheetsCommentCells = {
  /** Threads with their cell's current name (`anchorText`) and place (`anchorFrom`, for order). */
  threads: DocsCommentThread[];
  draft: DocsCommentThread | null;
  /** Where each thread (and the draft) sits now; missing when its cell is gone. */
  placed: Map<string, PlacedCell>;
  /** `sheetId:r:c` → the open thread on that cell. */
  openAt: Map<string, string>;
  openCount: number;
};

export const cellKey = (sheetId: string, r: number, c: number): string => `${sheetId}:${r}:${c}`;

const EMPTY: SheetsCommentCells = {
  threads: [],
  draft: null,
  placed: new Map(),
  openAt: new Map(),
  openCount: 0,
};

/** Places the comment threads on their cells, again on every doc change (`version`). */
export function useSheetsCommentCells(
  doc: Y.Doc,
  book: Workbook,
  version: number,
  comments: SheetsComments | undefined,
): SheetsCommentCells {
  const threads = comments?.threads;
  const draft = comments?.draft;
  return useMemo(() => {
    if (!threads) return EMPTY;
    const anchors = readCellAnchors(doc);
    const order = book.sheetIds();
    const placed = new Map<string, PlacedCell>();
    const openAt = new Map<string, string>();
    const decorate = (thread: DocsCommentThread, anchor: CellAnchor | undefined) => {
      const cell = anchor ? placeAnchor(book, anchor) : null;
      if (!cell) return thread;
      placed.set(thread.id, cell);
      if (!thread.resolved) openAt.set(cellKey(cell.sheetId, cell.r, cell.c), thread.id);
      return {
        ...thread,
        anchorText: cell.label,
        // Sheet, then row, then column: the panel lists comments in reading order.
        anchorFrom: order.indexOf(cell.sheetId) * 1e12 + cell.r * 1e5 + cell.c,
      };
    };
    const shown = withoutDuplicateNotes(threads, anchors, book);
    const placedThreads = shown.map((thread) =>
      decorate(showImportedThread(thread), anchors.get(thread.id)),
    );
    return {
      threads: placedThreads,
      draft: draft ? decorate(draft.thread, draft.anchor) : null,
      placed,
      openAt,
      openCount: shown.filter((thread) => !thread.resolved).length,
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `version` changes on each doc edit.
  }, [book, doc, draft, threads, version]);
}

/**
 * The marker on each commented cell of the sheet on screen: a corner flag drawn by CSS on
 * the grid's cell ids (`…-cell-{r}-{c}`), so the grid itself stays unaware of comments.
 */
export function commentMarkerCss(cells: SheetsCommentCells, sheetId: string): string {
  const selectors: string[] = [];
  for (const key of cells.openAt.keys()) {
    const [sheet, r, c] = key.split(":");
    if (sheet === sheetId) selectors.push(`.sheets-workspace__paper [id$="-cell-${r}-${c}"]`);
  }
  const draft = cells.draft ? cells.placed.get(cells.draft.id) : undefined;
  if (draft && draft.sheetId === sheetId)
    selectors.push(`.sheets-workspace__paper [id$="-cell-${draft.r}-${draft.c}"]`);
  // The amber of a commented passage in a Doc, as a flag in the top-right corner. Drawn once:
  // repeated, the gradient's next tile showed as a line along the cell's bottom edge.
  return selectors.length > 0
    ? `${selectors.join(",\n")} { background-image: linear-gradient(225deg, oklch(0.8 0.17 70) 0 0.4rem, transparent 0.4rem); background-repeat: no-repeat; }`
    : "";
}
