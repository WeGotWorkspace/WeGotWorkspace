import { relaySlotOf } from "@/lib/rtc/session/media-send-slots";
import type { MeetDcView } from "@/lib/rtc/session/meet-data-channel";
import {
  CAMERA_MAX_FRAMERATE,
  capHintEncoding,
  hintEncodingForView,
} from "@/meet-core/src/meet-video-hints";
import {
  clampVideoProfile,
  normalizeVideoProfile,
  VIDEO_PROFILE_SPECS,
  type VideoProfile,
} from "@/lib/rtc/video-profile";

/** Capture height the camera constraint asks for. Scale is relative to this. */
const CAMERA_CAPTURE_HEIGHT = 720;

/**
 * Height a screen share is sent at: text is unreadable at 360p, soft at 540p
 * and clean at 720p. Motion mode keeps the same target.
 */
const SCREEN_SHARE_TARGET_HEIGHT = 720;

export { CAMERA_MAX_FRAMERATE };

export type ScreenOptimize = "text" | "video";

export type VideoLimits = {
  maxVideoProfile: VideoProfile;
  maxVideoProfileRelay: VideoProfile;
  /** Admin switch "Pass video on in large calls" (#2562 relay tree). Missing means off. */
  relayTree?: boolean;
  /** Video as encoded frames in the relay tree (#2634). Missing means off. */
  videoFrames?: boolean;
};

export const DEFAULT_VIDEO_LIMITS: VideoLimits = {
  maxVideoProfile: "p720",
  maxVideoProfileRelay: "p360",
  relayTree: false,
  videoFrames: false,
};

/** Instance ceiling `audio` means this client must not send a camera. */
export function cameraMaxProfileIsAudio(limits: VideoLimits): boolean {
  return limits.maxVideoProfile === "audio";
}

export function videoLimitsFromJoin(value: unknown): VideoLimits {
  if (!value || typeof value !== "object") return DEFAULT_VIDEO_LIMITS;
  const limits = (
    value as {
      limits?: {
        maxVideoProfile?: unknown;
        maxVideoProfileRelay?: unknown;
        relayTree?: unknown;
        videoFrames?: unknown;
      };
    }
  ).limits;
  return {
    maxVideoProfile: normalizeVideoProfile(limits?.maxVideoProfile, "p720"),
    maxVideoProfileRelay: normalizeVideoProfile(limits?.maxVideoProfileRelay, "p360"),
    relayTree: limits?.relayTree === true,
    videoFrames: limits?.videoFrames === true,
  };
}

/** One remote peer sends 720p. Two or three send 360p. */
export function profileForPeerCount(remotePeers: number): VideoProfile {
  return remotePeers <= 1 ? "p720" : "p360";
}

/**
 * The profile a sender may use: the automatic pick, then every ceiling. The
 * minimum wins, so none of the caps can raise another.
 */
export function effectiveSendProfile(input: {
  remotePeers: number;
  limits: VideoLimits;
  relayed: boolean;
  lowData: boolean;
}): VideoProfile {
  let profile = profileForPeerCount(input.remotePeers);
  profile = clampVideoProfile(profile, input.limits.maxVideoProfile);
  if (input.relayed) profile = clampVideoProfile(profile, input.limits.maxVideoProfileRelay);
  if (input.lowData) profile = clampVideoProfile(profile, "p180");
  return profile;
}

/**
 * The ceiling for a screen share: every cap of `effectiveSendProfile` except the
 * peer count, which sizes the camera, not a share people need to read.
 */
export function effectiveShareProfile(input: {
  limits: VideoLimits;
  relayed: boolean;
  lowData: boolean;
}): VideoProfile {
  return effectiveSendProfile({ ...input, remotePeers: 1 });
}

/**
 * The capture's short edge (its height for a landscape screen or camera), or
 * the camera reference when the browser does not report a size.
 */
export function screenCaptureHeight(track: MediaStreamTrack): number {
  const { width, height } = track.getSettings?.() ?? {};
  if (!height) return CAMERA_CAPTURE_HEIGHT;
  return width ? Math.min(width, height) : height;
}

/** Down-scale for a share: 720p or the ceiling, whichever is lower. Never up. */
function screenShareScale(captureHeight: number, ceilingHeight: number | null): number {
  const target = Math.min(SCREEN_SHARE_TARGET_HEIGHT, ceilingHeight ?? SCREEN_SHARE_TARGET_HEIGHT);
  return captureHeight > target ? captureHeight / target : 1;
}

export function screenMaxFramerate(mode: ScreenOptimize, lowData: boolean): number {
  if (lowData) return 4;
  return mode === "video" ? 24 : 8;
}

export function screenContentHint(mode: ScreenOptimize): "detail" | "motion" {
  return mode === "video" ? "motion" : "detail";
}

export function screenDegradation(mode: ScreenOptimize): RTCDegradationPreference {
  return mode === "video" ? "maintain-framerate" : "maintain-resolution";
}

export type SenderApply = {
  /** Camera profile; a share takes its bitrate cap from this too. */
  profile: VideoProfile;
  /** Size ceiling for a share, from `effectiveShareProfile`. */
  shareProfile: VideoProfile;
  screen: boolean;
  screenMode: ScreenOptimize;
  lowData: boolean;
  /** The user's camera toggle. Absent means unknown: never switch the camera on. */
  cameraOn?: boolean;
  /**
   * The instance ceiling is `audio`: the shared camera track stays off. A
   * per-link `audio` ceiling (relay) only pauses this link's encoding.
   */
  cameraBlocked?: boolean;
  /** This link's last valid view hint (#2463). Absent or null: today's parameters. */
  view?: MeetDcView | null;
  /** Relay link (#2562): the camera's `maxBitrate`; the rung still follows the ceiling. */
  upliftBps?: number;
  /** Direct send budget (#2839): a share on this link never sends above this many bps. */
  shareCapBps?: number;
  /** Encode governor (#3023): a hinted camera link stays within this height and frame rate. */
  encodeCap?: { height: number; fps: number } | null;
};

export { selectedPairIsRelay } from "@/lib/rtc/stats";

function downscale(captureHeight: number, height: number): number {
  return height < captureHeight ? captureHeight / height : 1;
}

/** Today's share parameters. A hint only pauses or resumes a share; it never resizes it. */
function applyScreenEncoding(
  params: RTCRtpSendParameters,
  encoding: RTCRtpEncodingParameters,
  track: MediaStreamTrack,
  apply: SenderApply,
): void {
  const spec = VIDEO_PROFILE_SPECS[apply.profile];
  track.contentHint = screenContentHint(apply.screenMode);
  encoding.maxFramerate = screenMaxFramerate(apply.screenMode, apply.lowData);
  params.degradationPreference = screenDegradation(apply.screenMode);
  encoding.scaleResolutionDownBy = screenShareScale(
    screenCaptureHeight(track),
    VIDEO_PROFILE_SPECS[apply.shareProfile].height,
  );
  if (spec.maxBitrate) {
    encoding.maxBitrate =
      apply.shareCapBps === undefined
        ? spec.maxBitrate
        : Math.min(spec.maxBitrate, apply.shareCapBps);
  }
}

/**
 * Camera parameters for one link. Returns false when the link sends no video:
 * a per-link `audio` ceiling or a view that is not shown.
 */
function applyCameraEncoding(
  encoding: RTCRtpEncodingParameters,
  track: MediaStreamTrack,
  apply: SenderApply,
): boolean {
  if (apply.view) {
    const viewed = hintEncodingForView(apply.view, apply.profile);
    if (viewed === "paused") return false;
    const hinted = capHintEncoding(viewed, apply.encodeCap);
    encoding.maxBitrate = apply.upliftBps ?? hinted.maxBitrate;
    encoding.maxFramerate = hinted.maxFramerate;
    encoding.scaleResolutionDownBy = downscale(screenCaptureHeight(track), hinted.height);
    return true;
  }
  const spec = VIDEO_PROFILE_SPECS[apply.profile];
  if (!spec.height || !spec.maxBitrate) return false;
  encoding.maxBitrate = spec.maxBitrate;
  encoding.maxFramerate = CAMERA_MAX_FRAMERATE;
  encoding.scaleResolutionDownBy = downscale(CAMERA_CAPTURE_HEIGHT, spec.height);
  return true;
}

function senderParameters(
  sender: RTCRtpSender,
  track: MediaStreamTrack,
  apply: SenderApply,
  withFramerate: boolean,
): RTCRtpSendParameters {
  const params = sender.getParameters();
  if (!params.encodings || params.encodings.length === 0) params.encodings = [{}];
  const encoding = params.encodings[0] ?? {};
  params.encodings[0] = encoding;

  let sending: boolean;
  if (apply.screen) {
    applyScreenEncoding(params, encoding, track, apply);
    sending = apply.view?.on !== false;
  } else {
    sending = applyCameraEncoding(encoding, track, apply);
  }
  // `active` pauses this connection only. The camera track feeds every
  // connection, so `track.enabled` is never used for a pause.
  if (!sending) encoding.active = false;
  else if (encoding.active === false) encoding.active = true;
  if (!withFramerate) delete encoding.maxFramerate;
  return params;
}

/**
 * Encoding parameters only. No new offer: `setParameters` does not renegotiate.
 * The instance `audio` ceiling stops the camera track instead of sending a
 * black frame. A browser that rejects the call is asked once more without
 * `maxFramerate` (some WebKit builds); if that fails too, the link keeps its
 * previous parameters.
 */
export async function applyVideoSender(sender: RTCRtpSender, apply: SenderApply): Promise<void> {
  const track = sender.track;
  if (!track || track.kind !== "video") return;

  if (!apply.screen && apply.profile === "audio" && apply.cameraBlocked) {
    track.enabled = false;
    return;
  }
  // This runs on every connect and ICE change. Only resume a camera the user
  // still wants; never switch on a camera the user switched off.
  if (!apply.screen && apply.cameraOn === true) track.enabled = true;

  try {
    await sender.setParameters(senderParameters(sender, track, apply, true));
  } catch {
    try {
      await sender.setParameters(senderParameters(sender, track, apply, false));
    } catch {
      // A sender that is not ready yet is applied again on the next refresh.
    }
  }
}

export async function applyPeerVideoSenders(
  pc: RTCPeerConnection,
  input: Omit<SenderApply, "screen"> & { screenTrackId?: string | null },
): Promise<void> {
  // The relay slot carries a forwarded camera with per-child parameters (#2562).
  const relay = relaySlotOf(pc)?.sender;
  await Promise.all(
    pc
      .getSenders()
      .filter((sender) => sender.track?.kind === "video" && sender !== relay)
      .map((sender) =>
        applyVideoSender(sender, {
          ...input,
          screen: Boolean(input.screenTrackId) && sender.track?.id === input.screenTrackId,
        }),
      ),
  );
}

/** Low-data receive cap: the first peers, in a stable order, keep video. */
export function lowDataVideoPeerIds(peerIds: readonly string[], limit = 2): Set<string> {
  return new Set([...peerIds].sort().slice(0, limit));
}

/** Everyone past the cap is an avatar tile. Audio on that tile stays. */
export function remoteVideoSuppressed(
  peerId: string,
  remoteIds: readonly string[],
  lowData: boolean,
): boolean {
  if (!lowData) return false;
  return !lowDataVideoPeerIds(remoteIds).has(peerId);
}
