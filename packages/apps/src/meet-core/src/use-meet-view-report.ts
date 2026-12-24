import { createContext, useContext, useEffect, useRef, type RefObject } from "react";
import {
  meetViewRegistry,
  type MeetViewEntry,
  type MeetViewRegistry,
} from "@/meet-core/src/meet-view-registry";
import { isRtcDebugEnabled } from "@/lib/rtc/debug";
import { MEET_SHOWN_RATIO, meetVisibleShare } from "@/meet-core/src/meet-visible-share";

export { meetVisibleShare };

const SHOWN_RATIO = MEET_SHOWN_RATIO;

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

/**
 * Whether `element` is in the scrolling grid's view or the prefetch band below
 * it (`meetPrefetchMargin`): the geometry the prefetch observer reports, for
 * the re-check. Edges that only touch count, like an observer's threshold 0.
 */
export function meetNearView(element: Element, root: Element, rowPx: number): boolean {
  if (!element.isConnected) return false;
  const rect = element.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return false;
  const clip = root.getBoundingClientRect();
  const band = rowPx > 0 ? Math.round(rowPx) : clip.height / 2;
  return (
    rect.bottom >= clip.top &&
    rect.top <= clip.bottom + band &&
    rect.right >= clip.left &&
    rect.left <= clip.right
  );
}

/** What the observers last said, for the re-check's log line. */
type ObserverSeen = { inView: string; inViewAt: number; nearAt: number; since: number };

/** Evidence for the stability runs (Meet debug flag only): the observers had it wrong, and what they last said. */
function logViewRecheck(
  remoteId: string,
  where: string,
  share: number,
  seen: ObserverSeen,
  near: boolean,
  connected: boolean,
): void {
  if (!isRtcDebugEnabled()) return;
  const ago = (at: number) =>
    at < 0 ? "never" : `${Math.round((performance.now() - at) / 100) / 10}s ago`;
  console.info(
    `[meet] view re-check: ${remoteId} ${where}` +
      ` (share ${share.toFixed(2)}; in-view observer ${seen.inView}, ${ago(seen.inViewAt)};` +
      ` near ${near}, ${ago(seen.nearAt)}; connected ${connected};` +
      ` observing since ${ago(seen.since)})`,
  );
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

export function useMeetViewReport(
  remoteId: string | null,
  ref: RefObject<HTMLElement | null>,
  options: {
    featured: boolean;
    trackInView?: boolean;
    /** The tile letterboxes its camera (`object-fit: contain`) instead of filling it. */
    contain?: boolean;
    /** Each change of what the tile reports (a tile out of view shows its avatar). */
    onState?: (state: MeetViewState) => void;
  },
  registry: MeetViewRegistry = meetViewRegistry,
): void {
  const { featured } = options;
  const onStateRef = useRef(options.onState);
  onStateRef.current = options.onState;
  const containRef = useRef(options.contain === true);
  containRef.current = options.contain === true;
  const entryRef = useRef<MeetViewEntry | null>(null);
  const contain = options.contain === true;
  useEffect(() => {
    entryRef.current?.setContain(contain);
  }, [contain]);
  const trackInView = !featured && options.trackInView !== false;
  const scroll = useContext(MeetViewScrollRoot);
  const scrollRoot = scroll?.root ?? null;
  const coveredPx = scroll?.coveredPx ?? 0;
  const rowPx = scroll?.rowPx ?? 0;
  const prefetchMargin = meetPrefetchMargin(rowPx);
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
      const nowNear = scrollRoot ? meetNearView(element, scrollRoot, rowPx) : near;
      const clear = () => {
        viewRatio = share;
        if (scrollRoot && coveredPx > 0)
          clearRatio = meetVisibleShare(element, scrollRoot, coveredPx);
        fullness();
      };
      // Shown either way, and the prefetch band agrees: only full vs partial
      // can have been missed.
      if (nowShown === shown && nowNear === near) {
        if (shown) {
          clear();
          sync(before);
        }
        return;
      }
      const where = nowShown ? "in view" : nowNear ? "near view" : "out of view";
      logViewRecheck(remoteId, where, share, seen, near, element.isConnected);
      shown = nowShown;
      near = nowNear;
      clear();
      sync(before);
    };
    // Without IntersectionObserver every tile counts as in view.
    let shown = !trackInView || typeof IntersectionObserver === "undefined";
    // What the observers last said, for the re-check's log line.
    const seen: ObserverSeen = {
      inView: "silent",
      inViewAt: -1,
      nearAt: -1,
      since: performance.now(),
    };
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
        entry.update({ ...MEET_PARTIAL_VIEW, partial: true });
        return;
      }
      const rect = element.getBoundingClientRect();
      entry.update({ w: rect.width, h: rect.height });
    };
    // Which of hidden / prefetch / partial / full the tile is in.
    const report = (): MeetViewState =>
      prefetch() ? "prefetch" : !shown ? "hidden" : partial ? "partial" : "full";
    const sync = (before: MeetViewState) => {
      const now = report();
      // Size first: a tile that comes on for the prefetch band must not go out at full size.
      if (now !== before) measure();
      entry.setInView(shown || prefetch());
      if (now === before) return;
      onStateRef.current?.(now);
    };
    // Registered after the state it reads: the registry may call recheck from now on.
    const entry = registry.register(remoteId, {
      featured,
      contain: containRef.current,
      recheck: () => recheck(),
      node: () => element,
    });
    entryRef.current = entry;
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
    // A scroll-in the observers miss (#2977) is measured shortly after the scroll.
    const onScroll = () => registry.scrolled();
    if (inView && scrollRoot) scrollRoot.addEventListener("scroll", onScroll, { passive: true });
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
      scrollRoot?.removeEventListener("scroll", onScroll);
      element.removeEventListener("enterpictureinpicture", syncPictureInPicture);
      element.removeEventListener("leavepictureinpicture", syncPictureInPicture);
      entry.unregister();
      if (entryRef.current === entry) entryRef.current = null;
    };
  }, [
    coveredPx,
    featured,
    prefetchMargin,
    ref,
    registry,
    remoteId,
    rowPx,
    scrollRoot,
    trackInView,
  ]);
}
