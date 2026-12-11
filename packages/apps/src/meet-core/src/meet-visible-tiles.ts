/**
 * Which remote people get a video tile (#2465). Everyone else is audio only:
 * their tile is not mounted, so it does not register in the view registry and
 * their sender pauses the video on this link (#2464). Their audio keeps
 * playing and their speech level keeps being measured on this device.
 *
 * Speaking is detected from the audio levels this receiver already measures
 * (`useMeetSpeechLevels`): no wire message, works with old clients, and each
 * receiver decides its own set.
 */

/** Every tuning number in one place, so real-device tests (#2466) can retune them. */
export const MEET_VISIBLE_TILES_TUNING = {
  /**
   * Remote video tiles per device class: the most a stage of that size shows
   * on one page. The self tile and the featured share are extra. The grid
   * also stops at what fits the stage and at the device's tile budget
   * (#2815): a cheap phone shows about 4, a strong one about 6.
   */
  limits: { phone: 6, tablet: 9, desktop: 12 },
  /** Stage width (CSS px) below which the stage counts as a phone. */
  phoneMaxWidthPx: 640,
  /** Stage width (CSS px) below which the stage counts as a tablet. */
  tabletMaxWidthPx: 1024,
  /** Speech must last this long before it takes a video slot (spike: 500 ms). */
  promoteAfterMs: 500,
  /** A shown tile keeps its slot until it has been silent this long (spike: 4 s). */
  holdMs: 4000,
  /** A tile that just got its slot keeps it at least this long, so it never flashes in and out. */
  minShownMs: 1500,
  /** A pause in speech shorter than this does not end a turn. */
  speechGapMs: 400,
  /** While people are audio only, re-check the set this often. */
  tickMs: 500,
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
 * Remote tiles per page of the grid (#2815): what fits the stage, and no more
 * than this device can play smoothly (its tile budget). The tuning override
 * replaces both.
 */
export function meetTilesPerPage(deviceClass: MeetDeviceClass, budget: number): number {
  return (
    meetVisibleTilesOverride() ??
    Math.max(1, Math.min(MEET_VISIBLE_TILES_TUNING.limits[deviceClass], budget))
  );
}

/**
 * Everyone gets video when hiding would leave exactly one person out: a
 * "+1 audio only" tile saves one video and costs a tile, so it is never shown.
 * At the limit plus one, everyone fits; from the limit plus two, the extra
 * people are audio only.
 */
export function meetEveryoneFits(remoteCount: number, limit: number): boolean {
  return remoteCount <= Math.max(0, limit) + 1;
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

export type MeetVisibleTilesInput = {
  /** Remote people in join order. */
  remoteIds: readonly string[];
  /** Video slots for remote people. */
  limit: number;
  /** Always shown, in this order: the pinned person, the presenter. */
  mandatory: readonly string[];
  speech: Readonly<Record<string, MeetSpeechTurn>>;
  /** The set shown before this decision. */
  previous: readonly string[];
  /** When each shown person got their slot. */
  shownSince: Readonly<Record<string, number>>;
  now: number;
};

function recentlyHeard(turn: MeetSpeechTurn | undefined, now: number): boolean {
  return turn?.last != null && now - turn.last < MEET_VISIBLE_TILES_TUNING.holdMs;
}

function promoted(turn: MeetSpeechTurn | undefined, now: number): boolean {
  return turn?.since != null && now - turn.since >= MEET_VISIBLE_TILES_TUNING.promoteAfterMs;
}

/**
 * The remote people that get a video tile, in join order (so tiles do not
 * jump around the grid when the set changes).
 *
 * Order of claim on the slots:
 * 1. the pinned person and the presenter (always);
 * 2. shown people who still hold their slot: heard within the hold time, or
 *    shown for less than the minimum time (so a tile never flashes in and out);
 * 3. people who have been speaking for at least the promotion delay;
 * 4. other shown people, latest speaker first (nobody needs their slot);
 * 5. recent speakers, latest first;
 * 6. everyone else in join order.
 */
export function selectMeetVisibleTiles(input: MeetVisibleTilesInput): string[] {
  const { remoteIds, now, speech } = input;
  const limit = Math.max(0, input.limit);
  if (meetEveryoneFits(remoteIds.length, limit)) return [...remoteIds];

  const present = new Set(remoteIds);
  const picked = new Set<string>();
  const claim = (ids: Iterable<string>) => {
    for (const id of ids) {
      if (picked.size >= limit) return;
      if (present.has(id)) picked.add(id);
    }
  };

  claim(input.mandatory);
  const previous = input.previous.filter((id) => present.has(id));
  const holds = (id: string) => {
    const since = input.shownSince[id];
    const shownRecently = since !== undefined && now - since < MEET_VISIBLE_TILES_TUNING.minShownMs;
    return shownRecently || recentlyHeard(speech[id], now);
  };
  claim(previous.filter(holds));
  claim(
    remoteIds
      .filter((id) => promoted(speech[id], now))
      .sort((a, b) => (speech[a]?.since ?? 0) - (speech[b]?.since ?? 0)),
  );
  // Latest speaker first; people never heard keep join order at the end.
  const latestFirst = (a: string, b: string) => (speech[b]?.last ?? -1) - (speech[a]?.last ?? -1);
  claim([...previous].sort(latestFirst));
  claim(remoteIds.filter((id) => speech[id]?.last != null).sort(latestFirst));
  claim(remoteIds);

  return remoteIds.filter((id) => picked.has(id));
}
