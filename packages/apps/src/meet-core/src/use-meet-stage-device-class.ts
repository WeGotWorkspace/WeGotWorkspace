import { useEffect, useLayoutEffect, useState } from "react";
import {
  MEET_VISIBLE_TILES_OVERRIDE_EVENT,
  MEET_VISIBLE_TILES_OVERRIDE_KEY,
  meetDeviceClassForWidth,
  meetTuningAllowed,
  meetVisibleTilesOverride,
  type MeetDeviceClass,
} from "@/meet-core/src/meet-visible-tiles";

/** Device class of the call stage, from its own width (a side column on a laptop counts as a phone). */
export function useMeetStageDeviceClass(element: HTMLElement | null): MeetDeviceClass {
  // Start from the window (the stage is never wider), so a phone does not
  // mount (and resume) every remote tile before the first measurement.
  const [deviceClass, setDeviceClass] = useState<MeetDeviceClass>(() =>
    typeof window === "undefined" ? "desktop" : meetDeviceClassForWidth(window.innerWidth),
  );
  useLayoutEffect(() => {
    if (!element) return;
    const measure = () => {
      const width = element.getBoundingClientRect().width;
      if (width > 0) setDeviceClass(meetDeviceClassForWidth(width));
    };
    measure();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    observer?.observe(element);
    return () => observer?.disconnect();
  }, [element]);
  return deviceClass;
}

/**
 * A real-device tuning override (#2466) applies at once: from this tab's
 * setter, or from another tab (the `storage` event).
 */
export function useMeetVisibleTilesOverrideEvents(
  bump: (update: (n: number) => number) => void,
): void {
  useEffect(() => {
    const changed = () => bump((n) => n + 1);
    window.addEventListener(MEET_VISIBLE_TILES_OVERRIDE_EVENT, changed);
    return () => window.removeEventListener(MEET_VISIBLE_TILES_OVERRIDE_EVENT, changed);
  }, [bump]);

  useEffect(() => {
    if (!meetTuningAllowed()) return;
    let seen = meetVisibleTilesOverride();
    const onStorage = (event: StorageEvent) => {
      if (event.key !== null && event.key !== MEET_VISIBLE_TILES_OVERRIDE_KEY) return;
      const now = meetVisibleTilesOverride();
      if (now === seen) return;
      seen = now;
      bump((n) => n + 1);
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [bump]);
}
