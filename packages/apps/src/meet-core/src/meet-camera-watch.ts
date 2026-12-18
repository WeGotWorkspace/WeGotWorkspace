/**
 * A camera that stops giving frames while it looks fine (#2959): the track is
 * live, enabled and not muted, but the video encoders for it code nothing.
 * The frames watchdog in `MeetFramesOwnSender` only sees this while frames
 * run. A stalled camera starves the relays first, the tree drops them, and
 * the frames encoder closes before it can judge. Direct RTP keeps sending
 * then, at 0 fps. This watch reads the RTP side: when the camera's encoders
 * code no new frame for `stillMs`, it asks for the camera to be opened again.
 */

export const MEET_CAMERA_WATCH = {
  /** How often the RTP counters are read. */
  everyMs: 2000,
  /** No new coded frame for this long counts as a stalled camera. */
  stillMs: 8000,
  /** Camera reopens this watch asks for, per call. */
  reopens: 2,
} as const;

export type MeetCameraWatchHost = {
  /** The local camera track (not a share), or null. */
  camera: () => MediaStreamTrack | null;
  /** The user wants the camera on and the call allows it. */
  wanted: () => boolean;
  /**
   * Frames coded so far for `track` per active RTP encoder (by stats id), or
   * null when no encoder for it is active (nobody gets it directly).
   */
  framesEncoded: (track: MediaStreamTrack) => Promise<ReadonlyMap<string, number> | null>;
  /** The camera stalled: open it again. */
  stalled: (track: MediaStreamTrack) => void;
  now: () => number;
  setInterval: (fn: () => void, ms: number) => unknown;
  clearInterval: (id: unknown) => void;
};

/** Starts the watch; returns its stop. */
export function watchMeetCamera(
  host: MeetCameraWatchHost,
  tuning: { everyMs: number; stillMs: number; reopens: number } = MEET_CAMERA_WATCH,
): () => void {
  let last: { id: string; frames: ReadonlyMap<string, number>; since: number } | null = null;
  let reopens = 0;
  let reading = false;
  let stopped = false;

  const tick = async (): Promise<void> => {
    if (reading || stopped) return;
    const track = host.camera();
    if (
      !track ||
      !host.wanted() ||
      track.readyState !== "live" ||
      !track.enabled ||
      // Muted: the system paused the camera (another app, a call). It says
      // so itself; only a camera that looks fine and gives nothing is stalled.
      track.muted
    ) {
      last = null;
      return;
    }
    reading = true;
    let frames: ReadonlyMap<string, number> | null;
    try {
      frames = await host.framesEncoded(track);
    } catch {
      frames = null;
    } finally {
      reading = false;
    }
    if (stopped) return;
    const now = host.now();
    if (frames === null) {
      last = null;
      return;
    }
    if (!last || last.id !== track.id || moved(last.frames, frames)) {
      last = { id: track.id, frames, since: now };
      return;
    }
    last = { ...last, frames };
    if (now - last.since < tuning.stillMs || reopens >= tuning.reopens) return;
    reopens += 1;
    last = null;
    host.stalled(track);
  };

  const timer = host.setInterval(() => void tick(), tuning.everyMs);
  return () => {
    stopped = true;
    host.clearInterval(timer);
  };
}

/**
 * Any encoder coded a new frame, or a new encoder came. Per encoder, not a
 * sum: an encoder the plan pauses leaves the sum, which then falls for a
 * while although the others still code.
 */
function moved(before: ReadonlyMap<string, number>, now: ReadonlyMap<string, number>): boolean {
  for (const [id, frames] of now) {
    const was = before.get(id);
    if (was === undefined || frames > was) return true;
  }
  return false;
}

/**
 * Frames coded for `track` per active RTP encoder of these connections (by
 * connection and stats id), or null when none is active.
 */
export async function meetCameraFramesEncoded(
  connections: readonly RTCPeerConnection[],
  track: MediaStreamTrack,
): Promise<ReadonlyMap<string, number> | null> {
  const frames = new Map<string, number>();
  for (const [index, pc] of connections.entries()) {
    if (pc.connectionState === "closed") continue;
    for (const sender of pc.getSenders()) {
      if (sender.track !== track) continue;
      const report = await sender.getStats();
      report.forEach((stat: Record<string, unknown>) => {
        if (stat.type !== "outbound-rtp" || stat.active === false) return;
        frames.set(`${index}:${String(stat.id)}`, Number(stat.framesEncoded ?? 0));
      });
    }
  }
  return frames.size > 0 ? frames : null;
}
