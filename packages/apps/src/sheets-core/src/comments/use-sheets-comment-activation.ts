import { useEffect } from "react";
import type { SheetsCommentCells } from "@/sheets-core/src/comments/use-sheets-comment-cells";

/**
 * Which comment card is the active one: a new comment's draft, or the card of the cell the
 * selection steps onto. Returns that cell's thread id (if it has one) and a way to open a
 * thread from outside the grid (a margin dot).
 */
export function useSheetsCommentActivation(
  cells: SheetsCommentCells,
  activeCellKey: string,
  setActiveThreadId: (threadId: string) => void,
  openPanel: () => void,
): { activeCellThread: string | undefined; openThread: (threadId: string) => void } {
  const draftId = cells.draft?.id ?? null;
  useEffect(() => {
    if (draftId) setActiveThreadId(draftId);
  }, [draftId, setActiveThreadId]);

  const activeCellThread = cells.openAt.get(activeCellKey);
  useEffect(() => {
    if (activeCellThread) setActiveThreadId(activeCellThread);
  }, [activeCellThread, setActiveThreadId]);
  const openThread = (threadId: string) => {
    setActiveThreadId(threadId);
    openPanel();
  };
  return { activeCellThread, openThread };
}
