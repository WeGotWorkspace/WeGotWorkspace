import type { MeetDcView } from "@/lib/rtc/session/meet-data-channel";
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

/** A view hint and the connection whose data channel it arrived on. */
export type StoredViewHint = { pc: RTCPeerConnection; view: MeetDcView };

export type MeetViewHints = Map<string, StoredViewHint>;

/**
 * The hint for this link, or null. A hint that came in on another connection
 * (one that was replaced, or one that is not current yet) does not apply.
 */
export function viewHintForLink(
  link: MeetSendLink,
  hints: ReadonlyMap<string, StoredViewHint>,
): MeetDcView | null {
  const stored = hints.get(link.remoteId);
  return stored && stored.pc === link.pc ? stored.view : null;
}

/**
 * `setParameters` on every video sender, per connection: today's profile for
 * that link (peer count, admin, relay, low data), then that link's view hint
 * within it. No offer: the change stays on the existing peer connection,
 * including after a relay pair is selected.
 */
export async function applyMeetSendEncodings(
  links: readonly MeetSendLink[],
  remotePeers: number,
  limits: VideoLimits,
  prefs: MeetEncodingPrefs,
  cameraOn = false,
  hints: ReadonlyMap<string, StoredViewHint> = new Map(),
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
      await applyPeerVideoSenders(pc, {
        profile: effectiveSendProfile({ ...ceilings, remotePeers }),
        shareProfile: effectiveShareProfile(ceilings),
        screenMode: prefs.screenMode,
        lowData: prefs.lowData,
        screenTrackId: prefs.screenTrackId,
        cameraOn,
        cameraBlocked,
        view: viewHintForLink(link, hints),
      });
    }),
  );
}

export function cameraSendingDisabled(limits: VideoLimits | null | undefined): boolean {
  return cameraMaxProfileIsAudio(limits ?? DEFAULT_VIDEO_LIMITS);
}
