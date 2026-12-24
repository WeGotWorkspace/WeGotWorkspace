/**
 * How many remote video tiles a stage shows at once (#2465, #2815), and the
 * speech turns that bring a speaker onto the grid's first screen. Nobody
 * with the camera on is ever audio only: the grid and the filmstrip scroll,
 * a tile for everyone; tiles out of view report "not shown", so their
 * senders pause video (#2464).
 *
 * Speaking is detected from the audio levels this receiver already measures
 * (`useMeetSpeechLevels`): no wire message, works with old clients.
 */

/** Every tuning number in one place, so real-device tests (#2466) can retune them. */
export const MEET_VISIBLE_TILES_TUNING = {
  /**
   * Remote video tiles per device class: the most a stage of that size shows
   * on the grid's first screen. The self tile and the featured share are extra. The grid
   * also stops at what fits the stage and at the device's tile budget
   * (#2815): a cheap phone shows about 4, a strong one about 6.
   */
  limits: { phone: 6, tablet: 9, desktop: 12 },
  /** Stage width (CSS px) below which the stage counts as a phone. */
  phoneMaxWidthPx: 640,
  /** Stage width (CSS px) below which the stage counts as a tablet. */
  tabletMaxWidthPx: 1024,
  /** Speech must last this long before it moves the speaker onto the first screen (spike: 500 ms). */
  promoteAfterMs: 500,
  /** A pause in speech shorter than this does not end a turn. */
  speechGapMs: 400,
} as const;

export type MeetDeviceClass = keyof typeof MEET_VISIBLE_TILES_TUNING.limits;

/** Device class from the width the call stage actually has, not the screen. */
export function meetDeviceClassForWidth(widthPx: number): MeetDeviceClass {
  if (widthPx < MEET_VISIBLE_TILES_TUNING.phoneMaxWidthPx) return "phone";
  if (widthPx < MEET_VISIBLE_TILES_TUNING.tabletMaxWidthPx) return "tablet";
  return "desktop";
}

/**
 * Real-device tuning (#2466): `localStorage[MEET_VISIBLE_TILES_OVERRIDE_KEY]`
 * set to a whole number from 1 to 24 replaces the limit of every device class.
 * Read on every render and re-checked on a short tick, so a change applies in
 * a running call within a moment, without a reload (dispatching
 * `MEET_VISIBLE_TILES_OVERRIDE_EVENT` applies it at once). Only development
 * builds and builds made with `VITE_WGW_MEET_TUNING=1` read it; a release build
 * ignores it.
 */
export const MEET_VISIBLE_TILES_OVERRIDE_KEY = "wgw.dev.meetVisibleTiles";

const OVERRIDE_MAX = 24;

export function meetTuningAllowed(
  env: { DEV?: boolean; VITE_WGW_MEET_TUNING?: string } = import.meta.env,
): boolean {
  return Boolean(env.DEV) || env.VITE_WGW_MEET_TUNING === "1";
}

/** The override in force, or null (none, not allowed in this build, or not a valid number). */
export function meetVisibleTilesOverride(
  storage?: Pick<Storage, "getItem">,
  allowed: boolean = meetTuningAllowed(),
): number | null {
  if (!allowed) return null;
  let raw: string | null = null;
  try {
    // Read the global inside the try: blocked storage throws on the property read.
    raw = (storage ?? globalThis.localStorage)?.getItem(MEET_VISIBLE_TILES_OVERRIDE_KEY) ?? null;
  } catch {
    return null;
  }
  if (raw === null || !/^\d+$/.test(raw.trim())) return null;
  const value = Number(raw.trim());
  return value >= 1 && value <= OVERRIDE_MAX ? value : null;
}

/** Fired on `window` when the override changes in this tab, so a running call re-checks. */
export const MEET_VISIBLE_TILES_OVERRIDE_EVENT = "wgw:meet-visible-tiles-override";

/** Set (whole number 1–24) or clear (null, or any other value) the override in this browser and tell a running call. */
export function setMeetVisibleTilesOverride(value: number | null): void {
  try {
    const valid = value !== null && Number.isInteger(value) && value >= 1 && value <= OVERRIDE_MAX;
    if (!valid) globalThis.localStorage?.removeItem(MEET_VISIBLE_TILES_OVERRIDE_KEY);
    else globalThis.localStorage?.setItem(MEET_VISIBLE_TILES_OVERRIDE_KEY, String(value));
  } catch {
    // Storage blocked: nothing to override.
  }
  globalThis.dispatchEvent?.(new Event(MEET_VISIBLE_TILES_OVERRIDE_EVENT));
}

export function meetVisibleTileLimit(deviceClass: MeetDeviceClass): number {
  return meetVisibleTilesOverride() ?? MEET_VISIBLE_TILES_TUNING.limits[deviceClass];
}

/**
 * Remote tiles on the grid's first screen, before any scroll (#2815): what
 * fits the stage, and no more than this device can play smoothly (its tile
 * budget). The tuning override replaces both.
 */
export function meetFirstScreenTiles(deviceClass: MeetDeviceClass, budget: number): number {
  return (
    meetVisibleTilesOverride() ??
    Math.max(1, Math.min(MEET_VISIBLE_TILES_TUNING.limits[deviceClass], budget))
  );
}

/** One person's speech, as this receiver heard it. Times in ms. */
export type MeetSpeechTurn = {
  /** Start of the current turn, or null while silent. */
  since: number | null;
  /** Last moment they were heard speaking, or null if never. */
  last: number | null;
};

/**
 * Update one person's turn with a new sample. A short gap keeps the turn, so
 * the pauses between words do not restart the promotion delay.
 */
export function nextMeetSpeechTurn(
  turn: MeetSpeechTurn | undefined,
  speaking: boolean,
  now: number,
): MeetSpeechTurn {
  const previous = turn ?? { since: null, last: null };
  if (speaking) return { since: previous.since ?? now, last: now };
  if (previous.since === null) return previous;
  if (previous.last !== null && now - previous.last <= MEET_VISIBLE_TILES_TUNING.speechGapMs) {
    return previous;
  }
  return { since: null, last: previous.last };
}
