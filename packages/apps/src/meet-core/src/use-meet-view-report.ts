import { useEffect, type RefObject } from "react";
import { meetViewRegistry, type MeetViewRegistry } from "@/meet-core/src/meet-view-registry";

/** The share of a tile that must be on screen for it to count as shown. */
const SHOWN_RATIO = 0.01;

/**
 * Report how large this element shows `remoteId`'s video, so that sender can
 * size its video for this viewer (#2463). Pass `null` to report nothing (the
 * self tile, a tile without playback, the filmstrip copy of a pinned person,
 * a low-data avatar tile): that sender then pauses video to this viewer
 * (#2464). A grid or filmstrip tile scrolled out of view reports nothing
 * shown either, through the same hold. A featured tile, and an element that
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
  useEffect(() => {
    const element = ref.current;
    if (!remoteId || !element) return;
    const entry = registry.register(remoteId, { featured });
    const measure = () => {
      const rect = element.getBoundingClientRect();
      entry.update({ w: rect.width, h: rect.height });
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
              if (last)
                entry.setInView(last.isIntersecting && last.intersectionRatio >= SHOWN_RATIO);
            },
            { threshold: [0, SHOWN_RATIO] },
          );
    inView?.observe(element);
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
      element.removeEventListener("enterpictureinpicture", syncPictureInPicture);
      element.removeEventListener("leavepictureinpicture", syncPictureInPicture);
      entry.unregister();
    };
  }, [featured, ref, registry, remoteId, trackInView]);
}
