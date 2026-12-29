import type { MeetDcShownView, MeetDcView } from "@/lib/rtc/session/meet-data-channel";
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
  /**
   * A view lower than this (CSS px) is a prefetch: a tile just below what the
   * viewer sees (`MEET_PREFETCH_VIEW`). No real tile is this small.
   */
  prefetchBelowCssPx: 32,
  /** A prefetched tile only needs a picture ready to show: a few frames a second. */
  fpsPrefetch: 5,
  /** Receiver: a step up is sent once the view has been still this long. */
  upDebounceMs: 150,
  /** Receiver: a step down is sent only after the lower view held this long. */
  downHoldMs: 2000,
  /** Both sides: at most 4 frames (receiver) or applies (sender) per second per link. */
  minIntervalMs: 250,
  /**
   * Receiver: every open link hears the current view again this often, even
   * when nothing changed (a heartbeat of a few bytes), so a lost or stale view
   * frame heals on its own.
   */
  refreshMs: 5000,
  /**
   * Viewer: after something that moves tiles (a join or leave, a channel
   * opening, the grid reflowing, the page shown again) the call settles for
   * this long, and meanwhile each tile measures again and each link hears
   * its view every `settleTickMs`: a missed visibility event or a lost frame
   * heals within that, not within `refreshMs`.
   */
  settleMs: 10_000,
  settleTickMs: 1000,
  /**
   * Sender: a "not shown" heard longer ago than this, with no frame since,
   * counts as a small shown tile: a stale hint never keeps video off. Two
   * missed heartbeats and a margin.
   */
  staleOffMs: 12_000,
  /**
   * A remote video in picture-in-picture counts as one small shown tile
   * (#2464), in CSS pixels: about the size of a default browser PiP window.
   */
  pictureInPictureTile: { w: 320, h: 180 },
  /**
   * Viewer caps (the receiver puts them on its view frame). Measured on the
   * slowest phone we test (Galaxy A06, 10 people): it decodes 4 tiles at
   * 360p/15 plus 2 at 180p/10 smoothly. So on a touch device a grid tile
   * asks for at most 360p at 15 fps, and a tile only partly in view (under
   * the call controls) at most 180p at 10 fps, whatever its size. A featured
   * tile (pinned or the speaker on the stage) has no cap.
   */
  touchGridCap: { maxH: 360, maxFps: 15 },
  partialCap: { maxH: 180, maxFps: 10 },
} as const;

/** The camera is 16:9. */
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

/**
 * Below the ladder: what a prefetched tile gets (lab, A06, 10 peers: a tile
 * scrolled in from the prefetch row shows in about 175 ms and is sharp by
 * about 280 ms, for about 10% more download). Only a prefetch view reaches
 * it, so the ladder, its bottom rung and every rung step stay as they were.
 */
export const PREFETCH_RUNG: HintRung = { height: 90, maxBitrate: 50_000 };

const BOTTOM_RUNG = HINT_RUNGS[0] as HintRung;
const TOP_RUNG = HINT_RUNGS[HINT_RUNGS.length - 1] as HintRung;

/** What a link on the send budget's small rung costs, a share included: the bottom hint rung. */
export const SMALL_LINK_BPS = BOTTOM_RUNG.maxBitrate;

export type ShownView = MeetDcShownView;

/**
 * CSS pixels of picture height the tile shows. A camera fills its tile
 * (`object-fit: cover`), so the picture is as tall as the taller of the tile
 * and the width's 16:9 height; a letterboxed tile (`contain`) shows the
 * shorter of the two.
 */
function pictureHeightPx(view: ShownView): number {
  const byWidth = view.w * CAMERA_ASPECT;
  return view.contain ? Math.min(view.h, byWidth) : Math.max(view.h, byWidth);
}

/** Device pixels of picture height the tile can show, dpr capped. */
export function viewNeedPx(view: ShownView): number {
  return pictureHeightPx(view) * Math.min(view.dpr, VIEW_HINT_TUNING.dprCap);
}

/** The highest rung at or below the viewer's `maxH`, or null without a cap. */
function capRung(view: ShownView): HintRung | null {
  if (view.maxH === undefined) return null;
  return [...HINT_RUNGS].reverse().find((rung) => rung.height <= view.maxH!) ?? BOTTOM_RUNG;
}

/** A tile just below the view, which asks for a picture ready to scroll in. */
export function isPrefetchView(view: ShownView): boolean {
  return !view.feat && view.h < VIEW_HINT_TUNING.prefetchBelowCssPx;
}

/**
 * The smallest rung whose height is at least `coverFactor × need`; 720 above
 * that. A prefetch view gets `PREFETCH_RUNG`.
 */
export function rungForView(view: ShownView): HintRung {
  if (isPrefetchView(view)) return PREFETCH_RUNG;
  const wanted = VIEW_HINT_TUNING.coverFactor * viewNeedPx(view);
  const rung = HINT_RUNGS.find((step) => step.height >= wanted) ?? TOP_RUNG;
  const cap = capRung(view);
  return cap && cap.height < rung.height ? cap : rung;
}

/**
 * 12, 15 or 24 fps by the tile's CSS height, then the viewer's `maxFps`; the
 * featured tile always gets 24, a prefetch 5.
 */
export function fpsForView(view: ShownView): number {
  if (view.feat) return VIEW_HINT_TUNING.fpsLarge;
  if (isPrefetchView(view)) return VIEW_HINT_TUNING.fpsPrefetch;
  const bySize =
    view.h < VIEW_HINT_TUNING.fpsSmallBelowCssPx
      ? VIEW_HINT_TUNING.fpsSmall
      : view.h < VIEW_HINT_TUNING.fpsMediumBelowCssPx
        ? VIEW_HINT_TUNING.fpsMedium
        : VIEW_HINT_TUNING.fpsLarge;
  return Math.min(bySize, view.maxFps ?? bySize);
}

/**
 * A rung step down needs the need to sit clearly inside the lower rung, so a
 * tile resting on a boundary does not flap. Shared by receiver and sender.
 */
export function rungStepDownClears(view: ShownView, lower: HintRung): boolean {
  // Down to the viewer's cap: no band, the cap is not a size near a boundary.
  const cap = capRung(view);
  if (cap && lower.height >= cap.height) return true;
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
  // The prefetch rung sits below every ceiling's height.
  if (rung === PREFETCH_RUNG) {
    return {
      height: rung.height,
      maxBitrate: rung.maxBitrate,
      maxFramerate: Math.min(fps, CAMERA_MAX_FRAMERATE),
    };
  }
  // Every profile height is a rung, so the lower of the two is always on the ladder.
  const cap = Math.min(rung.height, ceilingHeight);
  const applied = HINT_RUNGS.filter((step) => step.height <= cap).at(-1) ?? BOTTOM_RUNG;
  return {
    height: applied.height,
    maxBitrate: applied.maxBitrate,
    maxFramerate: Math.min(fps, CAMERA_MAX_FRAMERATE),
  };
}

/**
 * The encode governor's cap (#3023) on a hinted encoding: the rung at or below
 * the cap's height and the lower frame rate. Only ever lowers; the prefetch
 * rung sits below every cap.
 */
export function capHintEncoding(
  encoding: HintEncoding,
  cap: { height: number; fps: number } | null | undefined,
): HintEncoding {
  if (!cap) return encoding;
  const maxFramerate = Math.min(encoding.maxFramerate, cap.fps);
  if (encoding.height <= cap.height) return { ...encoding, maxFramerate };
  const rung = HINT_RUNGS.filter((step) => step.height <= cap.height).at(-1) ?? BOTTOM_RUNG;
  return {
    height: rung.height,
    maxBitrate: Math.min(encoding.maxBitrate, rung.maxBitrate),
    maxFramerate,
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

/**
 * Featured exception (#2464): a link whose receiver shows this sender as the
 * featured tile is ceilinged as if it were the only remote person. Admin,
 * relay and low-data limits still apply per link.
 */
export function hintPeerCount(view: MeetDcView | null | undefined, remotePeers: number): number {
  return view?.on && view.feat ? 1 : remotePeers;
}

/**
 * What the receiver knows about its call for the viewer total: how many
 * remote people, today's per-link profile (peer count and admin limit, no
 * relay), and the featured link's ceiling (one peer and admin limit).
 */
export type ViewerCall = {
  remotePeers: number;
  perLink: VideoProfile;
  featuredCeiling: VideoProfile;
};

function profileBitrate(profile: VideoProfile): number {
  return VIDEO_PROFILE_SPECS[profile].maxBitrate ?? 0;
}

/** The viewer's budget: today's total, remote people times today's per-link bitrate. */
export function viewerBudgetBps(call: ViewerCall): number {
  return call.remotePeers * profileBitrate(call.perLink);
}

/**
 * The bitrate one link asks for within a ceiling. Not shown: 0. Null means
 * that sender has heard no view yet and sends today's profile.
 */
export function viewBitrateBps(view: MeetDcView | null, ceiling: VideoProfile): number {
  if (view === null) return profileBitrate(ceiling);
  if (!view.on) return 0;
  return clampHintToCeiling(rungForView(view), fpsForView(view), ceiling)?.maxBitrate ?? 0;
}

/**
 * The viewer's total with this featured request: the featured rung within its
 * ceiling, every other link within today's per-link profile, and remote people
 * without a view at today's bitrate. An upper bound: senders may clamp further.
 */
export function viewerTotalBps(
  featured: ShownView,
  others: readonly (MeetDcView | null)[],
  call: ViewerCall,
): number {
  const unreported = Math.max(0, call.remotePeers - 1 - others.length);
  return (
    viewBitrateBps(featured, call.featuredCeiling) +
    others.reduce((sum, view) => sum + viewBitrateBps(view, call.perLink), 0) +
    unreported * profileBitrate(call.perLink)
  );
}

/**
 * The largest size, same shape, that maps to `rung` or lower: the receiver
 * reports this instead of the real tile size to ask for one rung less.
 */
function largestViewForRung(view: ShownView, rung: HintRung): ShownView {
  const pictureHeight = pictureHeightPx(view);
  const wantedPicture =
    rung.height / VIEW_HINT_TUNING.coverFactor / Math.min(view.dpr, VIEW_HINT_TUNING.dprCap);
  const scale = Math.min(1, wantedPicture / pictureHeight);
  let next: ShownView = {
    ...view,
    w: Math.max(1, Math.floor(view.w * scale)),
    h: Math.max(1, Math.floor(view.h * scale)),
  };
  // Rounding can leave the picture a fraction too tall: shrink both sides in step.
  for (let shrink = 0.99; rungForView(next).height > rung.height && shrink > 0; shrink -= 0.01) {
    next = {
      ...view,
      w: Math.max(1, Math.floor(view.w * scale * shrink)),
      h: Math.max(1, Math.floor(view.h * scale * shrink)),
    };
  }
  return next;
}

/**
 * Viewer total (#2464): while the sum over every link is above today's
 * total, lower only the featured request, one rung at a time, down to the
 * bottom rung. Non-featured requests are never lowered for this.
 */
export function fitFeaturedView(
  featured: ShownView,
  others: readonly (MeetDcView | null)[],
  call: ViewerCall,
): ShownView {
  const budget = viewerBudgetBps(call);
  let fitted = featured;
  while (viewerTotalBps(fitted, others, call) > budget) {
    const applied = clampHintToCeiling(
      rungForView(fitted),
      fpsForView(fitted),
      call.featuredCeiling,
    );
    const index = applied ? HINT_RUNGS.findIndex((rung) => rung.height === applied.height) : 0;
    const lower = HINT_RUNGS[index - 1];
    if (!lower) break;
    fitted = largestViewForRung(fitted, lower);
  }
  return fitted;
}
