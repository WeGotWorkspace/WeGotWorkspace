import { createContext, useContext, useEffect, type RefObject } from "react";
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
 * How far below a scrolling grid a tile counts as "just below the view": about
 * one row of the phone grid.
 */
const PREFETCH_MARGIN = "0px 0px 50% 0px";

/**
 * The element a grid scrolls in (the phone grid). Tiles inside it that are
 * not in view but within `PREFETCH_MARGIN` below it ask for the prefetch view.
 */
export const MeetViewScrollRoot = createContext<HTMLElement | null>(null);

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
export function useMeetViewReport(
  remoteId: string | null,
  ref: RefObject<HTMLElement | null>,
  options: { featured: boolean; trackInView?: boolean },
  registry: MeetViewRegistry = meetViewRegistry,
): void {
  const { featured } = options;
  const trackInView = !featured && options.trackInView !== false;
  const scrollRoot = useContext(MeetViewScrollRoot);
  useEffect(() => {
    const element = ref.current;
    if (!remoteId || !element) return;
    const entry = registry.register(remoteId, { featured });
    let shown = !trackInView;
    let partial = false;
    let near = false;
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
    const report = () =>
      prefetch() ? "prefetch" : !shown ? "hidden" : partial ? "partial" : "full";
    const sync = (before: string) => {
      entry.setInView(shown || prefetch());
      if (report() !== before) measure();
    };
    measure();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    observer?.observe(element);
    // The viewport as root: an ancestor that scrolls clips the intersection too.
    // A tile that only touches the clip edge (the first tile of the next grid
    // page, #2815) counts as intersecting with ratio 0: it needs a visible
    // share, and the second threshold makes that share fire a callback.
    const inView =
      !trackInView || typeof IntersectionObserver === "undefined"
        ? null
        : new IntersectionObserver(
            (entries) => {
              const last = entries.at(-1);
              if (!last) return;
              const before = report();
              shown = last.isIntersecting && last.intersectionRatio >= SHOWN_RATIO;
              partial = shown && last.intersectionRatio < FULL_RATIO;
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
              near = last.isIntersecting;
              sync(before);
            },
            { root: scrollRoot, rootMargin: PREFETCH_MARGIN, threshold: [0] },
          );
    nearView?.observe(element);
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
      element.removeEventListener("enterpictureinpicture", syncPictureInPicture);
      element.removeEventListener("leavepictureinpicture", syncPictureInPicture);
      entry.unregister();
    };
  }, [featured, ref, registry, remoteId, scrollRoot, trackInView]);
}
