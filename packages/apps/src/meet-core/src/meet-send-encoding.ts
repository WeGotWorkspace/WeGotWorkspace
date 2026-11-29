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

/**
 * `setParameters` on every video sender. No offer: the profile change stays on
 * the existing peer connection, including after a relay pair is selected.
 */
export async function applyMeetSendEncodings(
  connections: readonly RTCPeerConnection[],
  remotePeers: number,
  limits: VideoLimits,
  prefs: MeetEncodingPrefs,
  cameraOn = false,
): Promise<void> {
  await Promise.all(
    connections.map(async (pc) => {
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
      });
    }),
  );
}

export function cameraSendingDisabled(limits: VideoLimits | null | undefined): boolean {
  return cameraMaxProfileIsAudio(limits ?? DEFAULT_VIDEO_LIMITS);
}
