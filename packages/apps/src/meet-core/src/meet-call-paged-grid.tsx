import { type CSSProperties, type ReactNode, useCallback, useEffect, useRef } from "react";
import { meetCallGridColumns } from "@/meet-core/src/meet-call-spotlight";
import { meetLabels } from "@/meet-core/src/meet-labels";
import { cn } from "@/lib/utils";
import "@/meet-core/src/meet-call-pages.css";

/** After the last scroll event, the swipe counts as done (browsers without `scrollend`). */
const SCROLL_SETTLE_MS = 150;

export type MeetCallPagedGridProps = {
  /** Remote ids per page; the self tile leads the first page. */
  pages: readonly (readonly string[])[];
  current: number;
  onCurrentChange: (page: number) => void;
  /** The self tile, first on page one. */
  self: ReactNode;
  /** One remote tile; `offPage` while its page is not the one shown. */
  renderTile: (id: string, offPage: boolean) => ReactNode;
  /** Columns for a page of this many tiles; default by count alone. */
  columnsFor?: (tiles: number) => number;
  /** The user scrolled, swiped or used the indicator (the grid holds re-paging a moment). */
  onActivity?: () => void;
  /** Dots per page, or "+N" for the people on other pages (#2815 design choice). */
  indicator?: MeetCallPageIndicator;
};

export type MeetCallPageIndicator = "dots" | "count";

/** "+N": how many people are on other pages; a press goes to the next page. */
function PageCount({
  pages,
  current,
  onSelect,
}: {
  pages: readonly (readonly string[])[];
  current: number;
  onSelect: (page: number) => void;
}) {
  const elsewhere = pages.reduce((sum, ids, page) => sum + (page === current ? 0 : ids.length), 0);
  const next = (current + 1) % pages.length;
  return (
    <nav className="meet-call-pages__dots" aria-label={meetLabels.gridPages}>
      <button
        type="button"
        className="meet-call-pages__more"
        aria-label={meetLabels.gridMoreLabel(elsewhere, next + 1, pages.length)}
        onClick={() => onSelect(next)}
      >
        {meetLabels.gridMore(elsewhere)}
      </button>
    </nav>
  );
}

function PageDots({
  count,
  current,
  onSelect,
}: {
  count: number;
  current: number;
  onSelect: (page: number) => void;
}) {
  return (
    <nav className="meet-call-pages__dots" aria-label={meetLabels.gridPages}>
      {Array.from({ length: count }, (_, page) => (
        <button
          key={page}
          type="button"
          className="meet-call-pages__dot"
          aria-label={meetLabels.gridPage(page + 1, count)}
          aria-current={page === current ? "page" : undefined}
          onClick={() => onSelect(page)}
        />
      ))}
    </nav>
  );
}

/**
 * The call grid in pages (#2815): each page shows at most the device's tile
 * budget, and the user swipes or scrolls sideways to the next, one page per
 * snap. Tiles on other pages are out of view, so they report nothing shown and
 * their senders pause video to this viewer (#2464). Dots (or "+N") under the
 * grid show there are more people and go to another page.
 */
export function MeetCallPagedGrid({
  pages,
  current,
  onCurrentChange,
  self,
  renderTile,
  columnsFor = meetCallGridColumns,
  onActivity,
  indicator = "dots",
}: MeetCallPagedGridProps) {
  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const settleRef = useRef<number | null>(null);

  const settle = useCallback(() => {
    const scroller = scrollerRef.current;
    if (!scroller || scroller.clientWidth <= 0) return;
    onCurrentChange(Math.round(Math.abs(scroller.scrollLeft) / scroller.clientWidth));
  }, [onCurrentChange]);

  useEffect(() => {
    const scroller = scrollerRef.current;
    if (!scroller) return;
    // `scrollend` where the browser has it; a short quiet after the last
    // scroll event elsewhere (Safari before 26). Settling twice is harmless.
    const onScroll = () => {
      onActivity?.();
      if (settleRef.current !== null) window.clearTimeout(settleRef.current);
      settleRef.current = window.setTimeout(settle, SCROLL_SETTLE_MS);
    };
    // A finger on the grid counts before anything scrolls.
    const touched = () => onActivity?.();
    scroller.addEventListener("scrollend", settle);
    scroller.addEventListener("scroll", onScroll, { passive: true });
    scroller.addEventListener("pointerdown", touched, { passive: true });
    return () => {
      scroller.removeEventListener("pointerdown", touched);
      scroller.removeEventListener("scrollend", settle);
      scroller.removeEventListener("scroll", onScroll);
      if (settleRef.current !== null) window.clearTimeout(settleRef.current);
    };
  }, [settle, onActivity]);

  // Fewer pages than before (people left, or a larger budget): the browser
  // clamps the scroll position, which may fire no scroll event.
  useEffect(() => {
    settle();
  }, [pages.length, settle]);

  const showPage = (page: number) => {
    const scroller = scrollerRef.current;
    if (!scroller) return;
    onActivity?.();
    const reduce = globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    scroller.scrollTo({ left: page * scroller.clientWidth, behavior: reduce ? "auto" : "smooth" });
  };

  return (
    <div className="meet-call-pages">
      <div ref={scrollerRef} className="meet-call-pages__scroller" data-current-page={current}>
        {pages.map((ids, page) => {
          const count = ids.length + (page === 0 ? 1 : 0);
          const columns = columnsFor(count);
          const offPage = page !== current;
          return (
            <ul
              key={page}
              className={cn("meet-call-stage__grid meet-call-pages__page")}
              data-count={count}
              data-columns={columns}
              data-page={page}
              aria-label={meetLabels.gridPage(page + 1, pages.length)}
              style={
                {
                  "--meet-call-grid-columns": columns,
                  "--meet-call-grid-rows": Math.ceil(count / columns),
                } as CSSProperties
              }
            >
              {page === 0 ? (
                <li key="self" className="meet-call-stage__grid-item">
                  {self}
                </li>
              ) : null}
              {ids.map((id) => (
                <li key={id} className="meet-call-stage__grid-item">
                  {renderTile(id, offPage)}
                </li>
              ))}
            </ul>
          );
        })}
      </div>
      {pages.length > 1 && indicator === "count" ? (
        <PageCount pages={pages} current={current} onSelect={showPage} />
      ) : null}
      {pages.length > 1 && indicator === "dots" ? (
        <PageDots count={pages.length} current={current} onSelect={showPage} />
      ) : null}
    </div>
  );
}
