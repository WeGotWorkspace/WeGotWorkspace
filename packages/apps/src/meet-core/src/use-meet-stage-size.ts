import { useLayoutEffect, useState } from "react";
import type { MeetStageSize } from "@/meet-core/src/meet-grid-fit";

/** Room under the grid for the page indicator (24 px target plus the 8 px gap). */
const INDICATOR_PX = 32;

function sameSize(a: MeetStageSize, b: MeetStageSize): boolean {
  return a.width === b.width && a.height === b.height;
}

/**
 * The room the call grid has inside the stage body (CSS px): its content box,
 * less the page indicator's row. Follows resizes and rotation.
 */
export function useMeetStageSize(element: HTMLElement | null): MeetStageSize {
  const [size, setSize] = useState<MeetStageSize>({ width: 0, height: 0 });
  useLayoutEffect(() => {
    if (!element) return;
    const measure = () => {
      const style = getComputedStyle(element);
      const px = (value: string) => Number.parseFloat(value) || 0;
      const next = {
        width: Math.round(element.clientWidth - px(style.paddingLeft) - px(style.paddingRight)),
        height: Math.round(
          element.clientHeight - px(style.paddingTop) - px(style.paddingBottom) - INDICATOR_PX,
        ),
      };
      setSize((was) => (sameSize(was, next) ? was : next));
    };
    measure();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    observer?.observe(element);
    return () => observer?.disconnect();
  }, [element]);
  return size;
}
