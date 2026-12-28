import type { MeetDcView } from "@/lib/rtc/session/meet-data-channel";
import { VIDEO_PROFILE_SPECS } from "@/lib/rtc/video-profile";
import { hintEncodingForView, hintPeerCount } from "@/meet-core/src/meet-video-hints";
import { effectiveSendProfile, type VideoLimits } from "@/meet-core/src/meet-video-sender";

/**
 * What a viewer's direct link sends today: its hint within today's ceiling. A
 * live share ignores the hint's size and sends the profile's bitrate.
 */
export function relayDirectBps(
  view: MeetDcView,
  call: {
    remotePeers: number;
    limits: VideoLimits;
    relayed: boolean;
    lowData: boolean;
    sharing: boolean;
  },
): number {
  const profile = effectiveSendProfile({
    remotePeers: hintPeerCount(view, call.remotePeers),
    limits: call.limits,
    relayed: call.relayed,
    lowData: call.lowData,
  });
  if (call.sharing && view.on) return VIDEO_PROFILE_SPECS[profile].maxBitrate ?? 0;
  const encoding = hintEncodingForView(view, profile);
  return encoding === "paused" ? 0 : encoding.maxBitrate;
}
