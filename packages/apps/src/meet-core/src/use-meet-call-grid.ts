import { useCallback, useRef, useState, type RefObject } from "react";
import type { MeetCallPageIndicator } from "@/meet-core/src/meet-call-paged-grid";
import { meetGridColumnsFor, meetRemoteTilesThatFit } from "@/meet-core/src/meet-grid-fit";
import {
  meetTilesPerPage,
  meetTuningAllowed,
  type MeetDeviceClass,
} from "@/meet-core/src/meet-visible-tiles";
import { useMeetCallPages } from "@/meet-core/src/use-meet-call-pages";
import { useMeetVisibleTilesOverrideEvents } from "@/meet-core/src/use-meet-stage-device-class";
import { useMeetStageSize } from "@/meet-core/src/use-meet-stage-size";
import { useMeetTileBudget } from "@/meet-core/src/use-meet-tile-budget";

/**
 * A new tile budget waits until the user has been on page one, hands off the
 * grid, this long: the grid never re-pages under their eyes.
 */
const QUIET_MS = 3000;

/**
 * Development and tuning builds: `localStorage[MEET_PAGE_INDICATOR_KEY] = "count"`
 * shows "+N" instead of the dots, so both can be compared on a device.
 */
export const MEET_PAGE_INDICATOR_KEY = "wgw.dev.meetPageIndicator";

export function meetPageIndicator(allowed: boolean = meetTuningAllowed()): MeetCallPageIndicator {
  if (!allowed) return "dots";
  try {
    return globalThis.localStorage?.getItem(MEET_PAGE_INDICATOR_KEY) === "count" ? "count" : "dots";
  } catch {
    return "dots";
  }
}

/**
 * The call grid's pages (#2815): how many remote tiles a page holds (what
 * fits the stage, what the device plays smoothly, the stage-size limit), who
 * sits on which page, and the columns per page. A budget change shows only on
 * page one at a quiet moment; a change of stage size shows at once.
 */
export function useMeetCallGrid(options: {
  body: HTMLElement | null;
  deviceClass: MeetDeviceClass;
  active: boolean;
  remoteIds: readonly string[];
  pinnedId: string | null;
  levelsRef: RefObject<Readonly<Record<string, number>>>;
  shownRef: RefObject<number>;
  /**
   * The phone grid scrolls: the first page holds the device's tile budget,
   * whatever fits on screen at once; everyone after that is in its overflow tile.
   */
  scrolls?: boolean;
}) {
  const { body, deviceClass, active, remoteIds, pinnedId, levelsRef, shownRef } = options;
  const size = useMeetStageSize(body);
  const currentRef = useRef(0);
  const activityRef = useRef(Number.NEGATIVE_INFINITY);
  const canApplyRef = useRef(
    () => currentRef.current === 0 && Date.now() - activityRef.current >= QUIET_MS,
  );
  const budget = useMeetTileBudget({ active, root: body, shownRef, canApplyRef });
  // A tuning override (#2466) re-pages at once.
  const [, setOverrideTick] = useState(0);
  useMeetVisibleTilesOverrideEvents(setOverrideTick);
  const perPage = meetTilesPerPage(
    deviceClass,
    options.scrolls ? budget : Math.min(budget, meetRemoteTilesThatFit(size)),
  );
  const grid = useMeetCallPages({ remoteIds, perPage, pinnedId, levelsRef });
  currentRef.current = grid.current;
  const onActivity = useCallback(() => {
    activityRef.current = Date.now();
  }, []);
  const columnsFor = useCallback(
    (tiles: number) => meetGridColumnsFor(tiles, size).columns,
    [size],
  );
  return { budget, perPage, grid, onActivity, columnsFor, indicator: meetPageIndicator() };
}
