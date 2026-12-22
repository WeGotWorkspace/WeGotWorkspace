import { buildMeetVideoConstraints } from "@/meet-core/src/meet-media-constraints";
import { releaseMeetCamera } from "@/meet-core/src/meet-local-track-enabled";

/** What a camera switch reads and changes in the call (`useMeetLocalMedia`). */
export type MeetCameraSwitchDeps = {
  /** The call's local stream; null before the lobby or once the call ended. */
  stream: () => MediaStream | null;
  /** The selected camera, when the open track cannot say its device. */
  selectedId: string | null;
  /** The user wants the camera on and the room allows it. */
  wanted: () => boolean;
  /** A screen share holds the video slot. */
  sharing: () => boolean;
  cameraTrack: { current: MediaStreamTrack | null };
  replaceVideoTrack: (track: MediaStreamTrack) => Promise<void>;
  /** The self view shows `stream` again. */
  preview: (stream: MediaStream) => void;
  select: (deviceId: string | null) => void;
  error: (message: string) => void;
  /** Neither camera opens: the camera is off now. */
  cameraLost: () => void;
  /** The new camera sends (refresh the device list: labels may appear). */
  switched: () => void;
};

const CAMERA_CONTENT_HINT = "motion";

function message(error: unknown): string {
  return error instanceof Error ? error.message : "Could not switch camera.";
}

async function openCamera(deviceId: string | null): Promise<MediaStreamTrack> {
  const opened = await navigator.mediaDevices.getUserMedia({
    audio: false,
    video: buildMeetVideoConstraints(deviceId ?? undefined),
  });
  const track = opened.getVideoTracks()[0];
  if (!track) throw new Error("Could not switch camera.");
  return track;
}

/**
 * Switch cameras (#3018). Stop the old camera first, then open the new one: a
 * phone that can open one camera at a time (Galaxy A06) rejects a second with
 * `NotReadableError`. If the new camera does not open, the old one is opened
 * again. The selection follows the camera that really sends. With no camera
 * open (camera off, or before the lobby) only the choice is kept.
 */
export async function switchMeetCamera(deviceId: string, deps: MeetCameraSwitchDeps) {
  const stream = deps.stream();
  const previous = stream?.getVideoTracks()[0];
  if (!stream || !previous) return deps.select(deviceId);
  const previousId = previous.getSettings?.().deviceId || deps.selectedId;
  if (previousId === deviceId) return deps.select(deviceId);

  const place = async (track: MediaStreamTrack): Promise<void> => {
    // Off during the prompt (#2779), the call ended, or a camera is already in:
    // keep nothing extra open.
    if (!deps.wanted() || deps.stream() !== stream || stream.getVideoTracks().length > 0)
      return track.stop();
    track.contentHint = CAMERA_CONTENT_HINT;
    track.enabled = previous.enabled;
    stream.addTrack(track);
    deps.cameraTrack.current = track;
    if (deps.sharing()) return;
    // The camera is open and in the stream either way (no session in the
    // lobby): a failed sender swap must not reopen or close the camera.
    try {
      await deps.replaceVideoTrack(track);
    } catch (e) {
      deps.error(message(e));
    }
    deps.preview(stream);
  };

  stream.removeTrack(previous);
  previous.stop();
  if (deps.cameraTrack.current === previous) deps.cameraTrack.current = null;
  let opened: MediaStreamTrack;
  try {
    opened = await openCamera(deviceId);
  } catch (e) {
    deps.error(message(e));
    try {
      await place(await openCamera(previousId));
      deps.select(previousId);
    } catch {
      releaseMeetCamera(stream);
      deps.cameraTrack.current = null;
      deps.cameraLost();
    }
    return;
  }
  await place(opened);
  deps.select(deviceId);
  deps.switched();
}

/** Run `task` after the switch in progress, if any: quick taps run one after the other. */
export function queueMeetCameraSwitch(
  pending: { current: Promise<void> | null },
  task: () => Promise<void>,
): Promise<void> {
  const busy = pending.current;
  const next: Promise<void> = (busy ? busy.then(task, task) : task()).finally(() => {
    if (pending.current === next) pending.current = null;
  });
  pending.current = next;
  return next;
}

/**
 * Wait for a camera switch in flight, if any. A switch leaves the stream
 * without a camera for a moment, and an empty video list would read as
 * "open the camera again". Callers check the ref first, so the normal path
 * keeps its timing.
 */
export async function settleMeetCameraSwitch(pending: { current: Promise<void> | null }) {
  if (pending.current) await pending.current.catch(() => undefined);
}
