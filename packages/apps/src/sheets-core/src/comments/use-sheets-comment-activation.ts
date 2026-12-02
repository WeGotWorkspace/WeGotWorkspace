import { useEffect } from "react";
import type { SheetsCommentCells } from "@/sheets-core/src/comments/use-sheets-comment-cells";

/** A new comment's draft opens its card on the cell. */
export function useSheetsCommentActivation(
  cells: SheetsCommentCells,
  openThread: (threadId: string) => void,
): void {
  const draftId = cells.draft?.id ?? null;
  useEffect(() => {
    if (draftId) openThread(draftId);
  }, [draftId, openThread]);
}
