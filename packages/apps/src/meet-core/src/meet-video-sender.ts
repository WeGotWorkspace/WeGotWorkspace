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

export const CAMERA_MAX_FRAMERATE = 24;

export type ScreenOptimize = "text" | "video";

export type VideoLimits = {
  maxVideoProfile: VideoProfile;
  maxVideoProfileRelay: VideoProfile;
};

export const DEFAULT_VIDEO_LIMITS: VideoLimits = {
  maxVideoProfile: "p720",
  maxVideoProfileRelay: "p360",
};

/** Instance ceiling `audio` means this client must not send a camera. */
export function cameraMaxProfileIsAudio(limits: VideoLimits): boolean {
  return limits.maxVideoProfile === "audio";
}

export function videoLimitsFromJoin(value: unknown): VideoLimits {
  if (!value || typeof value !== "object") return DEFAULT_VIDEO_LIMITS;
  const limits = (
    value as { limits?: { maxVideoProfile?: unknown; maxVideoProfileRelay?: unknown } }
  ).limits;
  return {
    maxVideoProfile: normalizeVideoProfile(limits?.maxVideoProfile, "p720"),
    maxVideoProfileRelay: normalizeVideoProfile(limits?.maxVideoProfileRelay, "p360"),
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
 * The capture's short edge (its height for a landscape screen), or the camera
 * reference when the browser does not report a size.
 */
function screenCaptureHeight(track: MediaStreamTrack): number {
  const { width, height } = track.getSettings?.() ?? {};
  if (!height) return CAMERA_CAPTURE_HEIGHT;
  return width ? Math.min(width, height) : height;
}

/** Down-scale for a share: 720p or the ceiling, whichever is lower. Never up. */
export function screenShareScale(captureHeight: number, ceilingHeight: number | null): number {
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
};

export { selectedPairIsRelay } from "@/lib/rtc/stats";

/**
 * Encoding parameters only. No new offer: `setParameters` does not renegotiate.
 * `audio` stops the camera track instead of sending a black frame.
 */
export async function applyVideoSender(sender: RTCRtpSender, apply: SenderApply): Promise<void> {
  const track = sender.track;
  if (!track || track.kind !== "video") return;

  if (!apply.screen && apply.profile === "audio") {
    track.enabled = false;
    return;
  }
  // This runs on every connect and ICE change. Only resume a camera the user
  // still wants (an audio-only relay pair that turned direct); never switch on
  // a camera the user switched off.
  if (!apply.screen && apply.cameraOn === true) track.enabled = true;

  const spec = VIDEO_PROFILE_SPECS[apply.profile];
  const params = sender.getParameters();
  if (!params.encodings || params.encodings.length === 0) params.encodings = [{}];
  const encoding = params.encodings[0] ?? {};
  params.encodings[0] = encoding;

  if (apply.screen) {
    track.contentHint = screenContentHint(apply.screenMode);
    encoding.maxFramerate = screenMaxFramerate(apply.screenMode, apply.lowData);
    params.degradationPreference = screenDegradation(apply.screenMode);
    encoding.scaleResolutionDownBy = screenShareScale(
      screenCaptureHeight(track),
      VIDEO_PROFILE_SPECS[apply.shareProfile].height,
    );
    if (spec.maxBitrate) encoding.maxBitrate = spec.maxBitrate;
  } else if (spec.height && spec.maxBitrate) {
    encoding.maxBitrate = spec.maxBitrate;
    encoding.maxFramerate = CAMERA_MAX_FRAMERATE;
    encoding.scaleResolutionDownBy =
      spec.height < CAMERA_CAPTURE_HEIGHT ? CAMERA_CAPTURE_HEIGHT / spec.height : 1;
  }

  await sender.setParameters(params);
}

export async function applyPeerVideoSenders(
  pc: RTCPeerConnection,
  input: Omit<SenderApply, "screen"> & { screenTrackId?: string | null },
): Promise<void> {
  await Promise.all(
    pc
      .getSenders()
      .filter((sender) => sender.track?.kind === "video")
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
