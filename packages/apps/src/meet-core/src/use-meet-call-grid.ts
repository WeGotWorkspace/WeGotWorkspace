import { useCallback, useRef, useState, type RefObject } from "react";
import {
  meetGridColumnsFor,
  meetRemoteTilesThatFit,
  type MeetStageSize,
} from "@/meet-core/src/meet-grid-fit";
import { meetFirstScreenTiles, type MeetDeviceClass } from "@/meet-core/src/meet-visible-tiles";
import { useMeetCallGridOrder } from "@/meet-core/src/use-meet-call-grid-order";
import { useMeetVisibleTilesOverrideEvents } from "@/meet-core/src/use-meet-stage-device-class";
import { useMeetStageSize } from "@/meet-core/src/use-meet-stage-size";
import { useMeetTileBudget } from "@/meet-core/src/use-meet-tile-budget";

/**
 * A new tile budget waits until the user has left the grid alone this long:
 * tiles never resize under their eyes while they scroll.
 */
const QUIET_MS = 3000;

/**
 * The desktop grid's columns and the rows in view before any scroll. The
 * first screen's tiles (the self tile included) are laid out as large as the
 * stage allows. When more people are in the call, only whole rows stay in
 * view, so never more tiles play at full size than the first screen holds;
 * everyone after them scrolls in below, in the same columns.
 */
export function meetScrollGridLayout(
  tiles: number,
  firstScreen: number,
  size: MeetStageSize,
): { columns: number; rows: number } {
  const shown = Math.max(1, Math.min(tiles, firstScreen));
  const { columns } = meetGridColumnsFor(shown, size);
  const rows = tiles > shown ? Math.floor(shown / columns) : Math.ceil(shown / columns);
  return { columns, rows: Math.max(1, rows) };
}

/**
 * The call grid (#2815), one scrolling list on every device: how many remote
 * tiles the first screen holds (what fits the stage, what the device plays
 * smoothly), the order (speaker and pinned person on the first screen), and
 * on a desktop stage the columns and rows of that first screen. A budget
 * change waits for a quiet moment; a change of stage size shows at once.
 */
export function useMeetCallGrid(options: {
  body: HTMLElement | null;
  deviceClass: MeetDeviceClass;
  active: boolean;
  remoteIds: readonly string[];
  pinnedId: string | null;
  levelsRef: RefObject<Readonly<Record<string, number>>>;
  shownRef: RefObject<number>;
  /** The phone grid: its tile size is fixed, so the stage size limits nothing. */
  phone?: boolean;
}) {
  const { body, deviceClass, active, remoteIds, pinnedId, levelsRef, shownRef } = options;
  const size = useMeetStageSize(body);
  const activityRef = useRef(Number.NEGATIVE_INFINITY);
  const canApplyRef = useRef(() => Date.now() - activityRef.current >= QUIET_MS);
  const budget = useMeetTileBudget({ active, root: body, shownRef, canApplyRef });
  // A tuning override (#2466) applies at once.
  const [, setOverrideTick] = useState(0);
  useMeetVisibleTilesOverrideEvents(setOverrideTick);
  const budgeted = meetFirstScreenTiles(
    deviceClass,
    options.phone ? budget : Math.min(budget, meetRemoteTilesThatFit(size)),
  );
  // The self tile leads the desktop grid.
  const layout = meetScrollGridLayout(remoteIds.length + 1, budgeted + 1, size);
  /** Remote tiles in view before any scroll: the speaker and the pinned person stay among them. */
  const firstScreen = options.phone
    ? budgeted
    : Math.max(1, Math.min(budgeted, layout.columns * layout.rows - 1));
  const order = useMeetCallGridOrder({ remoteIds, firstScreen, pinnedId, levelsRef });
  const onActivity = useCallback(() => {
    activityRef.current = Date.now();
  }, []);
  return { budget, firstScreen, order, onActivity, ...layout };
}
