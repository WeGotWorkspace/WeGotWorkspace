/**
 * How many remote video tiles this device may show at once (#2815). A weak
 * phone shows fewer tiles per page and the user swipes to the rest; video on
 * screen is never frozen to save work. Tiles off screen cost nothing: their
 * senders pause video to this viewer (#2464).
 *
 * The budget starts from a cautious guess about the device, then follows the
 * call's own signals every few seconds. Falling behind takes it no lower than a
 * floor (9 tiles on a desktop, the phone layout's 4 full tiles on a touch
 * screen); only a severe sample goes below it. It goes down fast when the device
 * falls behind (two bad samples in a row), and up one tile at a time after a long calm stretch with a
 * full page. A device that falls behind again right after a step up waits
 * twice as long before the next one, so it does not flip-flop.
 */

/** Every tuning number in one place, so real-device tests can retune them. */
export const MEET_TILE_BUDGET_TUNING = {
  min: 2,
  max: 12,
  /** How often the call's signals are judged. */
  sampleMs: 4000,
  /** Fewer decoded frames than this in a sample say nothing about drops. */
  minFrames: 30,
  /** Share of frames dropped that counts as falling behind. */
  behindDropRatio: 0.12,
  /** Share of frames dropped that takes two tiles off at once. */
  severeDropRatio: 0.3,
  /** A frames-path decode queue this long counts as falling behind (the decoder gives up at 16). */
  behindQueue: 6,
  /** Longest main-thread gap (ms) that counts as falling behind. */
  behindLagMs: 150,
  /** Longest main-thread gap (ms) that takes two tiles off at once. */
  severeLagMs: 400,
  /**
   * Lowest budget a "behind" sample reaches on a desktop: Wouter's up to 9
   * visible tiles. Only a severe sample goes lower.
   */
  floorDesktop: 9,
  /** The same on a touch screen: the phone layout's 4 full tiles. */
  floorTouch: 4,
  /**
   * Bad samples in a row before a step down: one stall (a join, a keyframe
   * storm) is not a slow device, two in a row are.
   */
  behindSamples: 2,
  /**
   * After a change, tiles mount and links resume from a keyframe: samples in
   * this window are not judged.
   */
  settleMs: 8000,
  /** A full page must run smoothly this long before one more tile is tried. */
  upAfterMs: 30_000,
  /** The longest the wait for a step up can grow to. */
  upAfterMaxMs: 240_000,
} as const;

export type MeetTileBudgetDevice = {
  /** `navigator.hardwareConcurrency`. */
  cores?: number;
  /** `navigator.deviceMemory` (Chromium only, capped at 8). */
  memoryGb?: number;
  /** `(pointer: coarse)`: a phone or tablet. */
  coarsePointer: boolean;
};

function clampBudget(value: number): number {
  return Math.min(MEET_TILE_BUDGET_TUNING.max, Math.max(MEET_TILE_BUDGET_TUNING.min, value));
}

/**
 * A cautious first guess, before the first frame. Touch devices start low
 * (a cheap Android phone reports 8 cores but 4 GB), laptops start high.
 */
export function initialMeetTileBudget(device: MeetTileBudgetDevice): number {
  const { cores, memoryGb, coarsePointer } = device;
  const fewCores = cores !== undefined && cores <= 4;
  if (coarsePointer) {
    let guess = 6;
    if (memoryGb !== undefined) guess = memoryGb <= 2 ? 2 : memoryGb <= 4 ? 4 : 6;
    return clampBudget(fewCores ? Math.min(guess, 3) : guess);
  }
  if (cores !== undefined && cores >= 8 && (memoryGb === undefined || memoryGb >= 8)) {
    return MEET_TILE_BUDGET_TUNING.max;
  }
  if (cores !== undefined && cores < 4) return clampBudget(4);
  return clampBudget(memoryGb !== undefined && memoryGb < 4 ? 6 : 9);
}

/** The device as this browser describes it. */
export function readMeetTileBudgetDevice(
  nav: (Navigator & { deviceMemory?: number }) | undefined = globalThis.navigator,
  matchMedia: ((query: string) => { matches: boolean }) | undefined = globalThis.matchMedia,
): MeetTileBudgetDevice {
  const cores = nav?.hardwareConcurrency;
  const memoryGb = nav?.deviceMemory;
  return {
    cores: typeof cores === "number" && cores > 0 ? cores : undefined,
    memoryGb: typeof memoryGb === "number" && memoryGb > 0 ? memoryGb : undefined,
    coarsePointer: Boolean(matchMedia?.("(pointer: coarse)").matches),
  };
}

/** One look at the call, taken every `sampleMs`. */
export type MeetTileBudgetSample = {
  /** Video frames decoded or presented in the sample, over every source. */
  decoded: number;
  /** Video frames dropped in the sample (before decode, or not drawn in time). */
  dropped: number;
  /** Longest frames-path decode queue seen in the sample. */
  queueMax: number;
  /**
   * Frames the page drew per second while measured; null when not measured.
   * Traced only, not judged: a page drawing less often while its videos drop no
   * frames is not falling behind (5 desktop windows on one Mac drew 17–24 per
   * second with 0–8% dropped, and the old 24 cut-off took them to 2 tiles).
   */
  drawnFps: number | null;
  /** Longest main-thread gap (ms) while measured; null when not measured. */
  lagMs: number | null;
  /** Remote video tiles on screen now. */
  shown: number;
};

export type MeetTileBudgetVerdict = "severe" | "behind" | "ok" | "unknown";

/** How the device kept up in one sample. */
export function judgeMeetTileSample(sample: MeetTileBudgetSample): MeetTileBudgetVerdict {
  const t = MEET_TILE_BUDGET_TUNING;
  const frames = sample.decoded + sample.dropped;
  const dropRatio = frames >= t.minFrames ? sample.dropped / frames : null;
  if ((dropRatio ?? 0) >= t.severeDropRatio || (sample.lagMs ?? 0) >= t.severeLagMs) {
    return "severe";
  }
  if (
    (dropRatio ?? 0) >= t.behindDropRatio ||
    sample.queueMax >= t.behindQueue ||
    (sample.lagMs ?? 0) >= t.behindLagMs
  ) {
    return "behind";
  }
  if (dropRatio === null && sample.lagMs === null && sample.drawnFps === null) return "unknown";
  return "ok";
}

export type MeetTileBudgetState = {
  budget: number;
  /** When the budget last changed (or the call started). */
  changedAt: number;
  /** Start of the current smooth stretch with a full page; null when there is none. */
  calmSince: number | null;
  /** How long a smooth full page must last before a step up. */
  upWaitMs: number;
  /** The direction of the last change. */
  last: "up" | "down" | null;
  /** Bad samples in a row so far. */
  behindRun: number;
  /** Lowest budget a "behind" sample reaches; a severe one goes lower. */
  floor: number;
};

/** The floor for this device: 9 tiles on a desktop, 4 on a touch screen. */
export function meetTileBudgetFloor(device: Pick<MeetTileBudgetDevice, "coarsePointer">): number {
  const t = MEET_TILE_BUDGET_TUNING;
  return device.coarsePointer ? t.floorTouch : t.floorDesktop;
}

/**
 * The starting state. The floor is never above the start: a weak device that
 * starts at 3 tiles keeps 3 as its floor.
 */
export function startMeetTileBudget(
  budget: number,
  now: number,
  floor: number = MEET_TILE_BUDGET_TUNING.min,
): MeetTileBudgetState {
  const start = clampBudget(budget);
  return {
    budget: start,
    floor: Math.min(start, clampBudget(floor)),
    changedAt: now,
    calmSince: null,
    upWaitMs: MEET_TILE_BUDGET_TUNING.upAfterMs,
    last: null,
    behindRun: 0,
  };
}

/** The budget after one more sample. */
export function nextMeetTileBudget(
  state: MeetTileBudgetState,
  sample: MeetTileBudgetSample,
  now: number,
): MeetTileBudgetState {
  const t = MEET_TILE_BUDGET_TUNING;
  if (now - state.changedAt < t.settleMs) return { ...state, calmSince: null, behindRun: 0 };
  const verdict = judgeMeetTileSample(sample);
  if (verdict === "severe" || verdict === "behind") {
    const behindRun = state.behindRun + 1;
    // Nothing on screen to take away: the slowdown is not the tiles'.
    if (sample.shown <= 0 || behindRun < t.behindSamples) {
      return { ...state, calmSince: null, behindRun };
    }
    const step = verdict === "severe" ? 2 : 1;
    const lower = clampBudget(Math.min(state.budget, sample.shown) - step);
    const budget = verdict === "severe" ? lower : Math.max(state.floor, lower);
    if (budget >= state.budget) return { ...state, calmSince: null, behindRun };
    // Behind again right after a step up: wait longer before the next try.
    const upWaitMs =
      state.last === "up" ? Math.min(t.upAfterMaxMs, state.upWaitMs * 2) : state.upWaitMs;
    return {
      ...state,
      budget,
      changedAt: now,
      calmSince: null,
      upWaitMs,
      last: "down",
      behindRun: 0,
    };
  }
  if (verdict === "unknown") return state;
  // Only a full page shows whether one more tile would still run smoothly.
  if (sample.shown < state.budget) return { ...state, calmSince: null, behindRun: 0 };
  const calmSince = state.calmSince ?? now;
  if (now - calmSince < state.upWaitMs || state.budget >= t.max) {
    return { ...state, calmSince, behindRun: 0 };
  }
  return {
    ...state,
    budget: state.budget + 1,
    changedAt: now,
    calmSince: null,
    upWaitMs: state.upWaitMs,
    last: "up",
    behindRun: 0,
  };
}
