import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { SheetsCommentCells } from "@/sheets-core/src/comments/use-sheets-comment-cells";
import "@/docs-core/src/collab/docs-collab-review/docs-collab-review-markers.css";
import "./sheets-comment-dots.css";

type Dot = { id: string; top: number; left: number };

/** Space between the sheet's last column and its dots, and the nearest a dot gets to the edge. */
const GAP_PX = 28;
const EDGE_PX = 14;
/** Dots this close in a row (px) are the same row's: each one steps out. */
const SAME_ROW_PX = 10;
const STEP_PX = 18;

export type SheetsCommentDotsProps = {
  cells: SheetsCommentCells;
  sheetId: string;
  activeThreadId: string | null;
  /** The comment's cell is on screen only while it is rendered; the dots follow the grid's scroll. */
  openLabel: string;
  onOpen: (threadId: string) => void;
};

/**
 * A dot beside the sheet on the row of each open comment (as in Docs), opening its card.
 * They sit just past the last column; when the sheet runs wider than the window they stay
 * on its right edge and the sheet fades out under them. Rendered inside the sheet's paper.
 */
export function SheetsCommentDots({
  cells,
  sheetId,
  activeThreadId,
  openLabel,
  onOpen,
}: SheetsCommentDotsProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const [dots, setDots] = useState<Dot[]>([]);
  const [fade, setFade] = useState<{ top: number; left: number; height: number } | null>(null);

  const measure = useCallback(() => {
    const host = hostRef.current;
    const paper = host?.parentElement;
    const scroller = paper?.querySelector<HTMLElement>(".sx-scroller");
    const layer = paper?.querySelector<HTMLElement>(".sx-layer");
    if (!host || !paper || !scroller || !layer) return;
    const paperRect = paper.getBoundingClientRect();
    const view = scroller.getBoundingClientRect();
    // Rows start below the sticky column heads.
    const headBottom =
      paper.querySelector(".sx-layer--sticky")?.getBoundingClientRect().bottom ?? view.top;
    const stuck = layer.getBoundingClientRect().right + GAP_PX > view.right - EDGE_PX;
    const baseLeft = Math.min(layer.getBoundingClientRect().right + GAP_PX, view.right - EDGE_PX);

    const found: Dot[] = [];
    for (const [key, threadId] of cells.openAt) {
      const [sheet, r] = key.split(":");
      if (sheet !== sheetId) continue;
      const cell = paper.querySelector(`[id*="-cell-${r}-"]`);
      if (!cell) continue;
      const rect = cell.getBoundingClientRect();
      const mid = rect.top + rect.height / 2;
      if (mid < headBottom || mid > view.bottom - 4) continue;
      found.push({ id: threadId, top: mid - paperRect.top, left: baseLeft - paperRect.left });
    }
    found.sort((a, b) => a.top - b.top);
    let run = 0;
    for (let i = 0; i < found.length; i += 1) {
      const previous = found[i - 1];
      run = previous && found[i]!.top - previous.top < SAME_ROW_PX ? run + 1 : 0;
      // Stuck at the edge, further dots step back in; otherwise they step out.
      found[i]!.left += stuck ? -run * STEP_PX : run * STEP_PX;
    }
    setDots(found);

    const hiddenRight = scroller.scrollWidth - scroller.scrollLeft - scroller.clientWidth > 1;
    setFade(
      hiddenRight
        ? { top: view.top - paperRect.top, left: view.right - paperRect.left, height: view.height }
        : null,
    );
  }, [cells, sheetId]);

  useLayoutEffect(() => {
    measure();
  }, [measure]);

  useEffect(() => {
    const paper = hostRef.current?.parentElement;
    const scroller = paper?.querySelector<HTMLElement>(".sx-scroller");
    if (!paper || !scroller) return;
    let frame = 0;
    const schedule = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(measure);
    };
    scroller.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", schedule);
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(schedule);
    observer?.observe(scroller);
    const layer = paper.querySelector(".sx-layer");
    if (layer) observer?.observe(layer);
    return () => {
      cancelAnimationFrame(frame);
      scroller.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
      observer?.disconnect();
    };
  }, [measure]);

  return (
    <div ref={hostRef} className="sheets-comment-dots" aria-hidden={dots.length === 0}>
      {fade ? (
        <div
          className="sheets-comment-dots__fade"
          style={{ top: fade.top, left: fade.left, height: fade.height }}
        />
      ) : null}
      {dots.map((dot) => (
        <button
          key={dot.id}
          type="button"
          className="docs-collab-review-markers__dot"
          data-kind="comment"
          data-active={dot.id === activeThreadId ? "true" : "false"}
          style={{ top: dot.top, left: dot.left }}
          aria-label={openLabel}
          onClick={() => onOpen(dot.id)}
        />
      ))}
    </div>
  );
}
