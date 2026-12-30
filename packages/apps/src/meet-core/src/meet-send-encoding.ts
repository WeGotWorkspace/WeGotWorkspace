import type { MeetDcView } from "@/lib/rtc/session/meet-data-channel";
import { capViewForEncode, type EncodeCap } from "@/meet-core/src/meet-encode-governor";
import {
  applyPeerVideoSenders,
  cameraMaxProfileIsAudio,
  effectiveSendProfile,
  effectiveShareProfile,
  selectedPairIsRelay,
  DEFAULT_VIDEO_LIMITS,
  type ScreenOptimize,
  type VideoLimits,
} from "@/meet-core/src/meet-video-sender";
import {
  HINT_RUNGS,
  SMALL_LINK_BPS,
  VIEW_HINT_TUNING,
  hintPeerCount,
} from "@/meet-core/src/meet-video-hints";

export type MeetEncodingPrefs = {
  lowData: boolean;
  screenMode: ScreenOptimize;
  screenTrackId: string | null;
};

export const DEFAULT_ENCODING_PREFS: MeetEncodingPrefs = {
  lowData: false,
  screenMode: "text",
  screenTrackId: null,
};

/** One remote person and the peer connection the mesh holds for them now. */
export type MeetSendLink = { remoteId: string; pc: RTCPeerConnection };

/**
 * A view hint, the connection whose data channel it arrived on, and when it
 * arrived (ms; the viewer repeats its view every `VIEW_HINT_TUNING.refreshMs`).
 */
export type StoredViewHint = { pc: RTCPeerConnection; view: MeetDcView; at?: number };

/**
 * What a stale "not shown" counts as: a small shown tile. A sender that has
 * heard no fresh hint from a connected viewer sends it the small rung rather
 * than nothing, so a lost or stale hint never freezes a tile that is in view.
 */
export const STALE_OFF_VIEW: MeetDcView = { on: true, w: 160, h: 90, dpr: 1, feat: false };

export type MeetViewHints = Map<string, StoredViewHint>;

/**
 * Relay tree overrides for this tab as a sender (#2562): relay links get the
 * uplift (top rung within the admin cap, at `uplift` bps); children that
 * confirmed relayed frames are paused on their direct link.
 */
export type MeetSendTree = {
  paused: ReadonlySet<string>;
  uplift: ReadonlyMap<string, number>;
  /**
   * The direct send budget (#2839): links stepped down to the small rung, or
   * off, so all direct video together fits the uplink. Absent: no cap.
   */
  capped?: ReadonlyMap<string, "small" | "off">;
  /**
   * The plain mesh's send budget: links stepped down to a hint rung between
   * full and small, by that rung's bitrate. Absent: none.
   */
  steps?: ReadonlyMap<string, number>;
  /**
   * The encode governor's cap (#3023): every hinted camera link stays within
   * this height and frame rate while the encoder cannot keep up. Absent: none.
   */
  encodeCap?: EncodeCap | null;
};

/**
 * The view a link stepped to a hint rung is sized for: a tile whose need
 * lands just inside that rung, so the hint ladder picks it (and its frame
 * rate). A featured view stays featured: a lower size, at the featured
 * frame rate. Null for a bitrate that is not a hint rung.
 */
export function budgetStepView(bps: number, feat = false): MeetDcView | null {
  const rung = HINT_RUNGS.find((candidate) => candidate.maxBitrate === bps);
  if (!rung) return null;
  // Just under the rung's height, after the cover factor: above the rung below.
  const h = (rung.height / VIEW_HINT_TUNING.coverFactor) * 0.99;
  return { on: true, w: Math.round((h * 16) / 9), h: Math.round(h), dpr: 1, feat };
}

/**
 * The view a link stepped down to the small rung is sized for: a small grid
 * tile, so the hint ladder picks its bottom rung at the small frame rate.
 */
export const BUDGET_SMALL_VIEW: MeetDcView = { on: true, w: 192, h: 108, dpr: 1, feat: false };

/** The view a relay link is sized for: a featured 720p tile, so the admin cap alone clamps it. */
const UPLIFT_VIEW: MeetDcView = { on: true, w: 1280, h: 720, dpr: 1, feat: true };

/** A budget's replacement view still honours the viewer's own `maxH` and `maxFps`. */
function keepViewCaps(replacement: MeetDcView, viewer: MeetDcView): MeetDcView {
  if (!replacement.on || !viewer.on) return replacement;
  return {
    ...replacement,
    ...(viewer.maxH !== undefined ? { maxH: viewer.maxH } : {}),
    ...(viewer.maxFps !== undefined ? { maxFps: viewer.maxFps } : {}),
  };
}

/**
 * The hint for this link, or null. A hint that came in on another connection
 * (one that was replaced, or one that is not current yet) does not apply. A
 * "not shown" older than `VIEW_HINT_TUNING.staleOffMs` counts as a small
 * shown tile (`STALE_OFF_VIEW`).
 */
export function viewHintForLink(
  link: MeetSendLink,
  hints: ReadonlyMap<string, StoredViewHint>,
  now: number = Date.now(),
): MeetDcView | null {
  const stored = hints.get(link.remoteId);
  if (!stored || stored.pc !== link.pc) return null;
  if (meetViewHintStale(stored, now)) return STALE_OFF_VIEW;
  return stored.view;
}

/** A "not shown" heard too long ago, with no frame since. */
export function meetViewHintStale(stored: StoredViewHint, now: number): boolean {
  return (
    !stored.view.on && stored.at !== undefined && now - stored.at > VIEW_HINT_TUNING.staleOffMs
  );
}

/**
 * `setParameters` on every video sender, per connection: today's profile for
 * that link (peer count, admin, relay, low data), then that link's view hint
 * within it. A featured hint counts one remote person for the peer-count
 * step. No offer: the change stays on the existing peer connection, including
 * after a relay pair is selected.
 */
export async function applyMeetSendEncodings(
  links: readonly MeetSendLink[],
  remotePeers: number,
  limits: VideoLimits,
  prefs: MeetEncodingPrefs,
  cameraOn = false,
  hints: ReadonlyMap<string, StoredViewHint> = new Map(),
  tree: MeetSendTree | null = null,
): Promise<void> {
  const cameraBlocked = cameraMaxProfileIsAudio(limits);
  await Promise.all(
    links.map(async (link) => {
      const { pc } = link;
      let relayed = false;
      try {
        relayed = await selectedPairIsRelay(pc);
      } catch {
        relayed = false;
      }
      const ceilings = { limits, relayed, lowData: prefs.lowData };
      const upliftBps = tree?.uplift.get(link.remoteId);
      let view = viewHintForLink(link, hints);
      const capped = tree?.capped?.get(link.remoteId);
      const stepBps = tree?.steps?.get(link.remoteId);
      const stepView =
        stepBps === undefined ? null : budgetStepView(stepBps, Boolean(view?.on && view.feat));
      if (tree?.paused.has(link.remoteId)) view = { on: false };
      else if (upliftBps !== undefined) view = UPLIFT_VIEW;
      else if (capped === "off" && view?.on) view = { on: false };
      // A share ignores the view's size, so "small" caps its bitrate at the floor the plan priced.
      else if (capped === "small" && view?.on) view = keepViewCaps(BUDGET_SMALL_VIEW, view);
      else if (stepView && view?.on) view = keepViewCaps(stepView, view);
      await applyPeerVideoSenders(pc, {
        // A featured link is ceilinged as if it were the only remote person (#2464).
        profile: effectiveSendProfile({
          ...ceilings,
          remotePeers: hintPeerCount(view, remotePeers),
        }),
        shareProfile: effectiveShareProfile(ceilings),
        screenMode: prefs.screenMode,
        lowData: prefs.lowData,
        screenTrackId: prefs.screenTrackId,
        cameraOn,
        cameraBlocked,
        view: upliftBps === undefined ? capViewForEncode(view, tree?.encodeCap) : view,
        upliftBps,
        shareCapBps:
          upliftBps !== undefined || !view?.on
            ? undefined
            : capped === "small"
              ? SMALL_LINK_BPS
              : stepView
                ? stepBps
                : undefined,
      });
    }),
  );
}

export function cameraSendingDisabled(limits: VideoLimits | null | undefined): boolean {
  return cameraMaxProfileIsAudio(limits ?? DEFAULT_VIDEO_LIMITS);
}
