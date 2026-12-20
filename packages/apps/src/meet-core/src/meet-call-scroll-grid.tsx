import { meetViewRegistry } from "@/meet-core/src/meet-view-registry";
import {
  type CSSProperties,
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { MeetViewScrollRoot } from "@/meet-core/src/use-meet-view-report";
import { cn } from "@/lib/utils";
import "@/meet-core/src/meet-call-scroll-grid.css";

export type MeetCallScrollGridProps = {
  /** Remote people, in grid order. */
  ids: readonly string[];
  renderTile: (id: string) => ReactNode;
  /** A tile before everyone else (the self tile on a desktop stage). */
  lead?: ReactNode;
  /** The grid's own class (`meet-call-stage__grid`, `meet-call-phone__grid`). */
  className: string;
  /** Each tile's list item class. */
  itemClassName: string;
  style?: CSSProperties;
  /** The user scrolled or touched the grid (the tile budget waits for a quiet moment). */
  onActivity?: () => void;
};

/** The height of one row with the gap below it, from the first tile (CSS px). */
function rowHeight(root: HTMLElement): number {
  const first = root.firstElementChild as HTMLElement | null;
  if (!first) return 0;
  const gap = Number.parseFloat(getComputedStyle(root).rowGap) || 0;
  return first.getBoundingClientRect().height + gap;
}

/**
 * The call grid, on every device (#2815): one list that scrolls, a tile for
 * everyone. Only what is in view costs anything (`use-meet-view-report`): a
 * tile in view gets video for its size, a tile partly in view the smallest
 * rung, the row just below the view a tiny picture at a low rate (so it is
 * there as soon as it scrolls in), and every other tile reports "not shown",
 * so its sender pauses video and the tile shows the avatar. The list runs on
 * under the floating call controls; its end padding (the controls' height)
 * lets the last row scroll clear of them, and a tile under them counts as
 * partly in view.
 */
export function MeetCallScrollGrid({
  ids,
  renderTile,
  lead,
  className,
  itemClassName,
  style,
  onActivity,
}: MeetCallScrollGridProps) {
  const [root, setRoot] = useState<HTMLUListElement | null>(null);
  const [rowPx, setRowPx] = useState(0);
  const [coveredPx, setCoveredPx] = useState(0);
  const count = ids.length + (lead ? 1 : 0);
  const order = ids.join("|");

  // Tiles moved (a join or leave, a new order, a new row height or controls
  // band): every tile measures again shortly and the view reports settle,
  // so a visibility event the observers missed costs no frozen tile.
  useEffect(() => {
    if (root) meetViewRegistry.settle();
  }, [root, order, rowPx, coveredPx]);

  // A new order: every tile measures where it is now, before the browser
  // paints. IntersectionObserver misses some keyed moves (stability runs: a
  // swapped pair kept each other's state until the heartbeat's re-check), so
  // a tile moved into view resumes without waiting for it.
  const lastOrder = useRef(order);
  useLayoutEffect(() => {
    if (lastOrder.current === order) return;
    lastOrder.current = order;
    meetViewRegistry.recheckNow();
  }, [order]);

  useEffect(() => {
    if (!root) return;
    // Whole pixels in 8 px steps: a re-measure that changes nothing visible
    // does not restart every tile's observers.
    const measure = () => {
      setRowPx(Math.round(rowHeight(root) / 8) * 8);
      // The end padding is the band the floating call controls cover.
      setCoveredPx(Math.round(Number.parseFloat(getComputedStyle(root).paddingBottom) || 0));
    };
    measure();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    observer?.observe(root);
    const first = root.firstElementChild;
    if (first) observer?.observe(first);
    return () => observer?.disconnect();
  }, [root, count]);

  useEffect(() => {
    if (!root || !onActivity) return;
    root.addEventListener("scroll", onActivity, { passive: true });
    root.addEventListener("pointerdown", onActivity, { passive: true });
    return () => {
      root.removeEventListener("scroll", onActivity);
      root.removeEventListener("pointerdown", onActivity);
    };
  }, [root, onActivity]);

  const scroll = useMemo(
    () => (root ? { root, rowPx, coveredPx } : null),
    [root, rowPx, coveredPx],
  );

  return (
    <MeetViewScrollRoot.Provider value={scroll}>
      <ul
        ref={setRoot}
        className={cn("meet-call-scroll-grid", className)}
        data-count={count}
        style={style}
      >
        {lead ? (
          <li key="lead" className={itemClassName}>
            {lead}
          </li>
        ) : null}
        {ids.map((id) => (
          <li key={id} className={itemClassName}>
            {renderTile(id)}
          </li>
        ))}
      </ul>
    </MeetViewScrollRoot.Provider>
  );
}
