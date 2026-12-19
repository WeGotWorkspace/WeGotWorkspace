import { createContext, useContext, useEffect, useRef, type RefObject } from "react";
import { meetViewRegistry, type MeetViewRegistry } from "@/meet-core/src/meet-view-registry";

/** The share of a tile that must be on screen for it to count as shown. */
const SHOWN_RATIO = 0.01;

/** Below this share on screen a shown tile is partly in view: it asks for the small view. */
const FULL_RATIO = 0.75;

/**
 * What a tile partly in view reports (CSS px): its sender sends the smallest
 * rung at the lowest frame rate until the tile is scrolled further in.
 */
export const MEET_PARTIAL_VIEW = { w: 160, h: 90 } as const;

/**
 * What a tile just below the view reports (CSS px): below every real tile, so
 * its sender sends the prefetch rung (`PREFETCH_RUNG`, 90p at 5 fps) and the
 * picture is there the moment the tile scrolls in.
 */
export const MEET_PREFETCH_VIEW = { w: 48, h: 27 } as const;

/**
 * The element the call grid scrolls in, the height of one of its rows with
 * the gap, and the band at its bottom that the floating call controls cover
 * (CSS px). A tile not in view but within one row below it is "just below
 * the view" and asks for the prefetch view. A row height of 0 (not measured
 * yet) counts half the grid's height. A tile under the controls is still in
 * view, but only partly: it is full only when three quarters of it are clear
 * of them.
 */
export type MeetViewScroll = { root: HTMLElement; rowPx: number; coveredPx?: number };

export const MeetViewScrollRoot = createContext<MeetViewScroll | null>(null);

/** The prefetch band below a scrolling grid: one row. */
export function meetPrefetchMargin(rowPx: number): string {
  return rowPx > 0 ? `0px 0px ${Math.round(rowPx)}px 0px` : "0px 0px 50% 0px";
}

/** The part of a scrolling grid clear of the call controls at its bottom. */
export function meetClearMargin(coveredPx: number): string {
  return `0px 0px ${-Math.max(0, Math.round(coveredPx))}px 0px`;
}

/**
 * Report how large this element shows `remoteId`'s video, so that sender can
 * size its video for this viewer (#2463). Pass `null` to report nothing (the
 * self tile, a tile without playback, the filmstrip copy of a pinned person,
 * a low-data avatar tile): that sender then pauses video to this viewer
 * (#2464). A grid or filmstrip tile scrolled out of view reports nothing
 * shown either, through the same hold; one less than three quarters in view
 * reports the small `MEET_PARTIAL_VIEW`. Inside a `MeetViewScrollRoot`, a
 * tile out of view but just below it reports `MEET_PREFETCH_VIEW` (order of
 * cost: hidden < prefetch < partial < in view < featured). A featured tile, and an element that
 * passes `trackInView: false` (the mini player card), always counts as in
 * view. A video inside the element that is in picture-in-picture counts as
 * one small shown tile, also while the tab is hidden or scrolled away.
 */
export type MeetViewState = "hidden" | "prefetch" | "partial" | "full";

/**
 * The share of `element` that is on screen: inside the window and every
 * ancestor that clips overflow (and, with `bottomInset`, above that band at
 * the bottom of `root`). 0 for an element with no size or one inside a
 * hidden ancestor. The geometric check behind the heartbeat's re-check.
 */
export function meetVisibleShare(
  element: HTMLElement,
  root: HTMLElement | null = null,
  bottomInset = 0,
): number {
  const rect = element.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return 0;
  let left = Math.max(rect.left, 0);
  let top = Math.max(rect.top, 0);
  let right = Math.min(rect.right, window.innerWidth);
  let bottom = Math.min(rect.bottom, window.innerHeight);
  for (let parent = element.parentElement; parent; parent = parent.parentElement) {
    const style = getComputedStyle(parent);
    if (style.display === "none" || style.visibility === "hidden") return 0;
    if (style.contentVisibility === "hidden") return 0;
    if (style.overflowX === "visible" && style.overflowY === "visible") continue;
    const clip = parent.getBoundingClientRect();
    left = Math.max(left, clip.left);
    top = Math.max(top, clip.top);
    right = Math.min(right, clip.right);
    bottom = Math.min(bottom, clip.bottom - (parent === root ? bottomInset : 0));
  }
  const width = Math.max(0, right - left);
  const height = Math.max(0, bottom - top);
  return (width * height) / (rect.width * rect.height);
}

export function useMeetViewReport(
  remoteId: string | null,
  ref: RefObject<HTMLElement | null>,
  options: {
    featured: boolean;
    trackInView?: boolean;
    /** Each change of what the tile reports (a tile out of view shows its avatar). */
    onState?: (state: MeetViewState) => void;
  },
  registry: MeetViewRegistry = meetViewRegistry,
): void {
  const { featured } = options;
  const onStateRef = useRef(options.onState);
  onStateRef.current = options.onState;
  const trackInView = !featured && options.trackInView !== false;
  const scroll = useContext(MeetViewScrollRoot);
  const scrollRoot = scroll?.root ?? null;
  const coveredPx = scroll?.coveredPx ?? 0;
  const prefetchMargin = meetPrefetchMargin(scroll?.rowPx ?? 0);
  useEffect(() => {
    const element = ref.current;
    if (!remoteId || !element) return;
    // The heartbeat's re-check, against a missed visibility event (a tile
    // that came into view by reflow, or out of a hidden surface): geometry
    // wins over what the observers last said.
    const recheck = () => {
      if (!trackInView || typeof IntersectionObserver === "undefined") return;
      const before = report();
      const share = meetVisibleShare(element);
      const nowShown = share >= SHOWN_RATIO;
      if (nowShown === shown) return;
      // Evidence for the stability runs: the observers had it wrong, and
      // what they last said.
      const ago = (at: number) =>
        at < 0 ? "never" : `${Math.round((performance.now() - at) / 100) / 10}s ago`;
      console.info(
        `[meet] view re-check: ${remoteId} ${nowShown ? "in view" : "out of view"}` +
          ` (share ${share.toFixed(2)}; in-view observer ${seen.inView}, ${ago(seen.inViewAt)};` +
          ` near ${near}, ${ago(seen.nearAt)}; connected ${element.isConnected};` +
          ` observing since ${ago(seen.since)})`,
      );
      shown = nowShown;
      viewRatio = share;
      if (scrollRoot && coveredPx > 0)
        clearRatio = meetVisibleShare(element, scrollRoot, coveredPx);
      fullness();
      sync(before);
    };
    const entry = registry.register(remoteId, { featured, recheck: () => recheck() });
    // Without IntersectionObserver every tile counts as in view.
    let shown = !trackInView || typeof IntersectionObserver === "undefined";
    // What the observers last said, for the re-check's log line.
    const seen = { inView: "silent", inViewAt: -1, nearAt: -1, since: performance.now() };
    let partial = false;
    let near = false;
    // Share of the tile clear of the call controls; null when nothing covers the grid.
    let clearRatio: number | null = null;
    let viewRatio = 0;
    const fullness = () => {
      partial = shown && (clearRatio ?? viewRatio) < FULL_RATIO;
    };
    const prefetch = () => !shown && near;
    const measure = () => {
      if (prefetch()) {
        entry.update(MEET_PREFETCH_VIEW);
        return;
      }
      if (partial) {
        entry.update(MEET_PARTIAL_VIEW);
        return;
      }
      const rect = element.getBoundingClientRect();
      entry.update({ w: rect.width, h: rect.height });
    };
    // Which of hidden / prefetch / partial / full the tile is in.
    const report = (): MeetViewState =>
      prefetch() ? "prefetch" : !shown ? "hidden" : partial ? "partial" : "full";
    const sync = (before: MeetViewState) => {
      entry.setInView(shown || prefetch());
      const now = report();
      if (now === before) return;
      measure();
      onStateRef.current?.(now);
    };
    measure();
    onStateRef.current?.(report());
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    observer?.observe(element);
    // The viewport as root: an ancestor that scrolls clips the intersection too.
    // A tile that only touches the clip edge (the first tile below a scrolling
    // grid, #2815) counts as intersecting with ratio 0: it needs a visible
    // share, and the second threshold makes that share fire a callback.
    const inView =
      !trackInView || typeof IntersectionObserver === "undefined"
        ? null
        : new IntersectionObserver(
            (entries) => {
              const last = entries.at(-1);
              if (!last) return;
              const before = report();
              seen.inView = `${last.isIntersecting ? "intersecting" : "not intersecting"} ${last.intersectionRatio.toFixed(2)}`;
              seen.inViewAt = performance.now();
              shown = last.isIntersecting && last.intersectionRatio >= SHOWN_RATIO;
              viewRatio = last.intersectionRatio;
              fullness();
              sync(before);
            },
            { threshold: [0, SHOWN_RATIO, FULL_RATIO] },
          );
    inView?.observe(element);
    // The row just below a scrolling grid: a picture ready before it scrolls in.
    const nearView =
      !inView || !scrollRoot
        ? null
        : new IntersectionObserver(
            (entries) => {
              const last = entries.at(-1);
              if (!last) return;
              const before = report();
              seen.nearAt = performance.now();
              near = last.isIntersecting;
              sync(before);
            },
            { root: scrollRoot, rootMargin: prefetchMargin, threshold: [0] },
          );
    nearView?.observe(element);
    // The grid above the call controls: a tile under them is only partly in view.
    const clearView =
      !inView || !scrollRoot || coveredPx <= 0
        ? null
        : new IntersectionObserver(
            (entries) => {
              const last = entries.at(-1);
              if (!last) return;
              const before = report();
              clearRatio = last.isIntersecting ? last.intersectionRatio : 0;
              fullness();
              sync(before);
            },
            {
              root: scrollRoot,
              rootMargin: meetClearMargin(coveredPx),
              threshold: [0, FULL_RATIO],
            },
          );
    if (clearView) clearRatio = 0;
    clearView?.observe(element);
    // Both events bubble from the video element inside this one.
    const syncPictureInPicture = () => {
      const pip = typeof document === "undefined" ? null : document.pictureInPictureElement;
      entry.setPictureInPicture(Boolean(pip && element.contains(pip)));
    };
    syncPictureInPicture();
    element.addEventListener("enterpictureinpicture", syncPictureInPicture);
    element.addEventListener("leavepictureinpicture", syncPictureInPicture);
    return () => {
      observer?.disconnect();
      inView?.disconnect();
      nearView?.disconnect();
      clearView?.disconnect();
      element.removeEventListener("enterpictureinpicture", syncPictureInPicture);
      element.removeEventListener("leavepictureinpicture", syncPictureInPicture);
      entry.unregister();
    };
  }, [coveredPx, featured, prefetchMargin, ref, registry, remoteId, scrollRoot, trackInView]);
}
