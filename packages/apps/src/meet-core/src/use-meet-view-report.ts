import { useEffect, type RefObject } from "react";
import { meetViewRegistry, type MeetViewRegistry } from "@/meet-core/src/meet-view-registry";

/**
 * Report how large this element shows `remoteId`'s video, so that sender can
 * size its video for this viewer (#2463). Pass `null` to report nothing (the
 * self tile, a tile without playback, the filmstrip copy of a pinned person).
 */
export function useMeetViewReport(
  remoteId: string | null,
  ref: RefObject<HTMLElement | null>,
  options: { featured: boolean },
  registry: MeetViewRegistry = meetViewRegistry,
): void {
  const { featured } = options;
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
    return () => {
      observer?.disconnect();
      entry.unregister();
    };
  }, [featured, ref, registry, remoteId]);
}
