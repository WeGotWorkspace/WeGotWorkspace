import type { MeetDcView } from "@/lib/rtc/session/meet-data-channel";
import { VIDEO_PROFILE_SPECS, type VideoProfile } from "@/lib/rtc/video-profile";

/**
 * Video hints (#2463): a receiver says how large it shows a sender, and the
 * sender picks a rung of this ladder for that one connection. The rung is
 * always clamped by today's ceilings (`effectiveSendProfile`), so a hint can
 * only lower what a link would send without it.
 *
 * Every tuning constant lives here so #2466 can retune without touching logic.
 */

/** Today's camera frame rate, and the cap for large and featured tiles. */
export const CAMERA_MAX_FRAMERATE = 24;

export const VIEW_HINT_TUNING = {
  /** A dpr of 3 on a phone is not worth the bytes: size for at most 2. */
  dprCap: 2,
  /** A rung covers a tile when its height is at least this share of the need. */
  coverFactor: 0.85,
  /** Down from rung R to L only when `coverFactor × need ≤ stepDownBand × height(L)`. */
  stepDownBand: 0.9,
  /** Frame rate caps by tile height in CSS pixels. */
  fpsSmallBelowCssPx: 120,
  fpsSmall: 12,
  fpsMediumBelowCssPx: 240,
  fpsMedium: 15,
  fpsLarge: CAMERA_MAX_FRAMERATE,
  /** Receiver: a step up is sent once the view has been still this long. */
  upDebounceMs: 150,
  /** Receiver: a step down is sent only after the lower view held this long. */
  downHoldMs: 2000,
  /** Both sides: at most 4 frames (receiver) or applies (sender) per second per link. */
  minIntervalMs: 250,
} as const;

/** Tiles draw video with `object-fit: contain`; the camera is 16:9. */
const CAMERA_ASPECT = 9 / 16;

export type HintRung = { height: number; maxBitrate: number };

/**
 * Today's profile rungs plus 540p, smallest first. Not in
 * `VIDEO_PROFILES_RANKED`: that list mirrors the server's admin profiles.
 */
export const HINT_RUNGS: readonly HintRung[] = [
  { height: 180, maxBitrate: 120_000 },
  { height: 270, maxBitrate: 250_000 },
  { height: 360, maxBitrate: 500_000 },
  { height: 540, maxBitrate: 800_000 },
  { height: 720, maxBitrate: 1_200_000 },
];

const BOTTOM_RUNG = HINT_RUNGS[0] as HintRung;
const TOP_RUNG = HINT_RUNGS[HINT_RUNGS.length - 1] as HintRung;

export type ShownView = Extract<MeetDcView, { on: true }>;

/** Device pixels of picture height the tile can show: contain fit, dpr capped. */
export function viewNeedPx(view: ShownView): number {
  const pictureHeight = Math.min(view.h, view.w * CAMERA_ASPECT);
  return pictureHeight * Math.min(view.dpr, VIEW_HINT_TUNING.dprCap);
}

/** The smallest rung whose height is at least `coverFactor × need`; 720 above that. */
export function rungForView(view: ShownView): HintRung {
  const wanted = VIEW_HINT_TUNING.coverFactor * viewNeedPx(view);
  return HINT_RUNGS.find((rung) => rung.height >= wanted) ?? TOP_RUNG;
}

/** 12, 15 or 24 fps by the tile's CSS height; the featured tile always gets 24. */
export function fpsForView(view: ShownView): number {
  if (view.feat) return VIEW_HINT_TUNING.fpsLarge;
  if (view.h < VIEW_HINT_TUNING.fpsSmallBelowCssPx) return VIEW_HINT_TUNING.fpsSmall;
  if (view.h < VIEW_HINT_TUNING.fpsMediumBelowCssPx) return VIEW_HINT_TUNING.fpsMedium;
  return VIEW_HINT_TUNING.fpsLarge;
}

/**
 * A rung step down needs the need to sit clearly inside the lower rung, so a
 * tile resting on a boundary does not flap. Shared by receiver and sender.
 */
export function rungStepDownClears(view: ShownView, lower: HintRung): boolean {
  return (
    VIEW_HINT_TUNING.coverFactor * viewNeedPx(view) <= VIEW_HINT_TUNING.stepDownBand * lower.height
  );
}

export type HintEncoding = { height: number; maxBitrate: number; maxFramerate: number };

/**
 * The lower of the hint's rung and the ceiling, and the lower frame rate.
 * Null under an `audio` ceiling: no camera, whatever the hint.
 */
export function clampHintToCeiling(
  rung: HintRung,
  fps: number,
  ceiling: VideoProfile,
): HintEncoding | null {
  const ceilingHeight = VIDEO_PROFILE_SPECS[ceiling].height;
  if (ceilingHeight === null) return null;
  // Every profile height is a rung, so the lower of the two is always on the ladder.
  const cap = Math.min(rung.height, ceilingHeight);
  const applied = HINT_RUNGS.filter((step) => step.height <= cap).at(-1) ?? BOTTOM_RUNG;
  return {
    height: applied.height,
    maxBitrate: applied.maxBitrate,
    maxFramerate: Math.min(fps, CAMERA_MAX_FRAMERATE),
  };
}

/** What one link's camera sends for a valid hint: a clamped encoding, or paused. */
export function hintEncodingForView(
  view: MeetDcView,
  ceiling: VideoProfile,
): HintEncoding | "paused" {
  if (!view.on) return "paused";
  return clampHintToCeiling(rungForView(view), fpsForView(view), ceiling) ?? "paused";
}
