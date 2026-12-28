import { reopenMeetCamera } from "@/meet-core/src/meet-camera-reopen";
import { meetCameraFramesEncoded, watchMeetCamera } from "@/meet-core/src/meet-camera-watch";
import { buildMeetVideoConstraints } from "@/meet-core/src/meet-media-constraints";

/**
 * After a track swap inside a remote stream (relay tree child), re-assign the
 * stream to every video element that shows it: script track changes fire no
 * event the element reacts to.
 */
export function rebindVideoElements(stream: MediaStream): void {
  if (typeof document === "undefined") return;
  for (const element of Array.from(document.querySelectorAll("video"))) {
    if (element.srcObject !== stream) continue;
    element.srcObject = stream;
    void element.play().catch(() => {});
  }
}

export type MeetSessionCameraDeps = {
  /** The local stream while in a call, else null (a reopen then stops). */
  stream: () => MediaStream | null;
  /** The local stream, in a call or not. */
  localStream: () => MediaStream | null;
  /** The camera is wanted and allowed to send. */
  wanted: () => boolean;
  /** The screen share's track id, while sharing. */
  screenTrackId: () => string | null | undefined;
  replaceVideoTrack: (track: MediaStreamTrack) => Promise<void>;
  peerConnections: () => RTCPeerConnection[];
};

/** A call's camera: the track the encoder reads, and recovery from a stall (#2959). */
export class MeetSessionCamera {
  private reopening = false;

  private stopWatch: (() => void) | null = null;

  constructor(private readonly deps: MeetSessionCameraDeps) {}

  /** The camera as the encoder reads it: the local video track that is not the share. */
  track(): MediaStreamTrack | null {
    const screenId = this.deps.screenTrackId();
    const track = this.deps
      .localStream()
      ?.getVideoTracks()
      .find((candidate) => candidate.id !== screenId && candidate.readyState === "live");
    return track ?? null;
  }

  /**
   * The frames watchdog or the RTP camera watch found the camera stalled: open
   * it again, one at a time. The new track replaces it on every direct link,
   * and frames come back on it.
   */
  async reopen(stalled: MediaStreamTrack): Promise<void> {
    if (this.reopening) return;
    this.reopening = true;
    try {
      const result = await reopenMeetCamera(stalled, {
        stream: () => this.deps.stream(),
        wanted: () => this.deps.wanted(),
        sharing: () => Boolean(this.deps.screenTrackId()),
        open: (deviceId) =>
          navigator.mediaDevices.getUserMedia({
            audio: false,
            video: buildMeetVideoConstraints(deviceId),
          }),
        replaceVideoTrack: (track) => this.deps.replaceVideoTrack(track),
      });
      console.warn(`[meet] camera reopen after a stall: ${result}`);
      // The self-view shows the same stream; Safari does not follow a script track swap.
      const stream = this.deps.stream();
      if (result === "reopened" && stream) rebindVideoElements(stream);
    } finally {
      this.reopening = false;
    }
  }

  /** A camera whose RTP encoders code nothing while it looks fine is opened again. */
  startWatch(): void {
    this.stopWatch?.();
    this.stopWatch = watchMeetCamera({
      camera: () => this.track(),
      wanted: () => this.deps.wanted(),
      framesEncoded: (track) => meetCameraFramesEncoded(this.deps.peerConnections(), track),
      stalled: (track) => {
        console.warn("[meet] camera stalled: its video encoders code no frames");
        void this.reopen(track);
      },
      now: () => Date.now(),
      setInterval: (fn, ms) => setInterval(fn, ms),
      clearInterval: (id) => clearInterval(id as ReturnType<typeof setInterval>),
    });
  }

  stopWatching(): void {
    this.stopWatch?.();
    this.stopWatch = null;
  }
}
