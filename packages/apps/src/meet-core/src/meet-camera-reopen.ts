/**
 * Open the camera again after it stalled mid-call (#2959). Seen on iPhone
 * Safari: the camera track stays `live`, not muted, but gives no frames (or
 * black ones). Nothing on the track tells, so the frames camera watchdog
 * (`meet-frames-own-sender.ts`) does, and this replaces the track:
 *
 * - a new camera track from the same device, opened before the old one stops
 *   (as `switchCamera` does), takes the old one's place in the local stream,
 *   so the self-view and the frames sender follow it;
 * - the direct video senders get it with `replaceTrack`, unless a screen
 *   share holds the video slot (ending the share brings the live camera back);
 * - the camera turned off, or the call ended, while it opened: the new track
 *   is stopped and nothing changes.
 */

export type MeetCameraReopenResult = "reopened" | "skipped" | "failed";

export type MeetCameraReopenDeps = {
  /** The call's local stream; null once the call ended. */
  stream: () => MediaStream | null;
  /** The user wants the camera on and the room allows it. */
  wanted: () => boolean;
  /** A screen share holds the video slot. */
  sharing: () => boolean;
  /** A new camera-only stream from `deviceId` (any camera when undefined). */
  open: (deviceId: string | undefined) => Promise<MediaStream>;
  replaceVideoTrack: (track: MediaStreamTrack) => Promise<void>;
};

export async function reopenMeetCamera(
  stalled: MediaStreamTrack,
  deps: MeetCameraReopenDeps,
): Promise<MeetCameraReopenResult> {
  const stream = deps.stream();
  if (!stream || !deps.wanted() || !stream.getVideoTracks().includes(stalled)) return "skipped";
  let opened: MediaStream;
  try {
    opened = await deps.open(stalled.getSettings?.().deviceId || undefined);
  } catch {
    return "failed";
  }
  const track = opened.getVideoTracks()[0];
  if (!track) return "failed";
  // The camera went off, the call ended, or another path replaced the track meanwhile.
  if (deps.stream() !== stream || !deps.wanted() || !stream.getVideoTracks().includes(stalled)) {
    track.stop();
    return "skipped";
  }
  track.contentHint = stalled.contentHint || "motion";
  track.enabled = stalled.enabled;
  stream.removeTrack(stalled);
  stalled.stop();
  stream.addTrack(track);
  if (deps.sharing()) return "reopened";
  try {
    await deps.replaceVideoTrack(track);
  } catch {
    // The new track is the stream's camera; the senders keep the old one until the next swap.
    return "failed";
  }
  return "reopened";
}

/**
 * A share ended: send the camera again. The remembered track while it is
 * live, else the local stream's live camera (it was opened again, #2959).
 */
export async function sendLiveMeetCamera(
  remembered: { current: MediaStreamTrack | null },
  stream: MediaStream | null,
  replaceVideoTrack: (track: MediaStreamTrack) => Promise<void>,
): Promise<void> {
  const current = remembered.current;
  if (!current || current.readyState === "ended") {
    remembered.current =
      stream?.getVideoTracks().find((track) => track.readyState !== "ended") ?? null;
  }
  if (remembered.current) await replaceVideoTrack(remembered.current);
}
