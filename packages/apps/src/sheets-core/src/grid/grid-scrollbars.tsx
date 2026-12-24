import { useEffect, useLayoutEffect, useRef, type RefObject } from "react";

export type GridScrollbarsProps = {
  scrollerRef: RefObject<HTMLDivElement | null>;
  /** Sticky heads at the top (column heads + frozen rows): the vertical bar starts below. */
  top: number;
  /** Sticky heads at the start (row heads + frozen columns): the horizontal bar starts after. */
  start: number;
  /** Changes when the content size changes (rows, columns, widths). */
  contentKey: string;
};

const MIN_THUMB = 28;
/** Room the other bar takes at the far end, so the two never cross. */
const BAR = 12;

type Axis = "y" | "x";

/**
 * Scrollbars that cover only what scrolls. The column and row heads are sticky inside the
 * scroller, so native bars would run beside them (and Firefox ignores track styling); the
 * native bars are hidden and these overlay the body instead. They follow the scroller's own
 * position through refs (the grid's scroll state moves in steps during a fling), and a
 * drag or a click on the track scrolls the scroller, so keyboard and wheel stay native.
 */
export function GridScrollbars({ scrollerRef, top, start, contentKey }: GridScrollbarsProps) {
  const vTrack = useRef<HTMLDivElement>(null);
  const vThumb = useRef<HTMLDivElement>(null);
  const hTrack = useRef<HTMLDivElement>(null);
  const hThumb = useRef<HTMLDivElement>(null);
  const metrics = useRef({ y: { track: 0, thumb: 0, max: 0 }, x: { track: 0, thumb: 0, max: 0 } });
  const update = useRef<() => void>(() => {});

  useLayoutEffect(() => {
    const el = scrollerRef.current;
    if (!el) return;
    const run = () => {
      const maxY = el.scrollHeight - el.clientHeight;
      const maxX = el.scrollWidth - el.clientWidth;
      const showY = maxY > 0.5;
      const showX = maxX > 0.5;
      const lay = (
        axis: Axis,
        track: HTMLDivElement | null,
        thumb: HTMLDivElement | null,
        show: boolean,
        size: number,
        scrollSize: number,
        pos: number,
        max: number,
        head: number,
        other: boolean,
      ) => {
        if (!track || !thumb) return;
        track.hidden = !show;
        if (!show) return;
        const length = Math.max(0, size - head - (other ? BAR : 0));
        const visible = (size - head) / Math.max(1, scrollSize - head);
        const thumbLen = Math.min(length, Math.max(MIN_THUMB, length * visible));
        const offset = max > 0 ? ((length - thumbLen) * pos) / max : 0;
        metrics.current[axis] = { track: length, thumb: thumbLen, max };
        if (axis === "y") {
          track.style.top = `${head}px`;
          track.style.bottom = other ? `${BAR}px` : "0px";
          thumb.style.height = `${thumbLen}px`;
          thumb.style.transform = `translateY(${offset}px)`;
        } else {
          track.style.left = `${head}px`;
          track.style.right = other ? `${BAR}px` : "0px";
          thumb.style.width = `${thumbLen}px`;
          thumb.style.transform = `translateX(${offset}px)`;
        }
      };
      lay(
        "y",
        vTrack.current,
        vThumb.current,
        showY,
        el.clientHeight,
        el.scrollHeight,
        el.scrollTop,
        maxY,
        top,
        showX,
      );
      lay(
        "x",
        hTrack.current,
        hThumb.current,
        showX,
        el.clientWidth,
        el.scrollWidth,
        el.scrollLeft,
        maxX,
        start,
        showY,
      );
    };
    update.current = run;
    run();
    el.addEventListener("scroll", run, { passive: true });
    const ro = new ResizeObserver(run);
    ro.observe(el);
    return () => {
      el.removeEventListener("scroll", run);
      ro.disconnect();
    };
  }, [scrollerRef, top, start]);

  useEffect(() => {
    update.current();
  }, [contentKey]);

  const onThumbDown = (axis: Axis) => (e: React.PointerEvent<HTMLDivElement>) => {
    const el = scrollerRef.current;
    if (!el || e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const thumb = e.currentTarget;
    thumb.setPointerCapture(e.pointerId);
    thumb.dataset.dragging = "true";
    const from = axis === "y" ? e.clientY : e.clientX;
    const scrollFrom = axis === "y" ? el.scrollTop : el.scrollLeft;
    const { track, thumb: len, max } = metrics.current[axis];
    const ratio = track > len ? max / (track - len) : 0;
    const move = (ev: PointerEvent) => {
      const delta = (axis === "y" ? ev.clientY : ev.clientX) - from;
      if (axis === "y") el.scrollTop = scrollFrom + delta * ratio;
      else el.scrollLeft = scrollFrom + delta * ratio;
    };
    const up = () => {
      delete thumb.dataset.dragging;
      thumb.removeEventListener("pointermove", move);
      thumb.removeEventListener("pointerup", up);
      thumb.removeEventListener("pointercancel", up);
    };
    thumb.addEventListener("pointermove", move);
    thumb.addEventListener("pointerup", up);
    thumb.addEventListener("pointercancel", up);
  };

  /** A click on the track pages toward the click, like a native bar. */
  const onTrackDown = (axis: Axis) => (e: React.PointerEvent<HTMLDivElement>) => {
    const el = scrollerRef.current;
    const thumb = axis === "y" ? vThumb.current : hThumb.current;
    if (!el || !thumb || e.target !== e.currentTarget || e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const rect = thumb.getBoundingClientRect();
    if (axis === "y") {
      const page = el.clientHeight - top;
      el.scrollBy({ top: e.clientY < rect.top ? -page : page });
    } else {
      const page = el.clientWidth - start;
      el.scrollBy({ left: e.clientX < rect.left ? -page : page });
    }
  };

  return (
    <>
      <div
        ref={vTrack}
        className="sx-sbar sx-sbar--y"
        aria-hidden="true"
        onPointerDown={onTrackDown("y")}
      >
        <div ref={vThumb} className="sx-sbar__thumb" onPointerDown={onThumbDown("y")} />
      </div>
      <div
        ref={hTrack}
        className="sx-sbar sx-sbar--x"
        aria-hidden="true"
        onPointerDown={onTrackDown("x")}
      >
        <div ref={hThumb} className="sx-sbar__thumb" onPointerDown={onThumbDown("x")} />
      </div>
    </>
  );
}
