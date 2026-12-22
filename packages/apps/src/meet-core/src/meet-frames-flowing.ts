/**
 * Frames at a camera's pace (#2801): this many new frames within `FLOW_WINDOW_MS`.
 * A disabled track still sends black frames at about one a second, which must
 * not count as a camera that is back.
 */
export const FLOW_FRAMES = 4;
export const FLOW_WINDOW_MS = 1000;
/**
 * Flowing frames that drop below `FLOW_KEEP_FRAMES` within this long: the
 * camera went off again. A pace, not just "a frame": black frames at about
 * one a second must not keep the picture up.
 */
export const FLOW_STALL_MS = 2000;
export const FLOW_KEEP_FRAMES = 3;
/** How often a stall is looked for, and frames are counted. */
const FLOW_POLL_MS = 250;

/**
 * Tell `onChange(true)` when `el` presents frames at a camera's pace, and
 * `onChange(false)` when those frames stop again. Returns the stop function.
 * A tile whose camera is announced off uses this to show the picture with the
 * first frames, before the announcement that the camera is on comes in over
 * the server, and to hide it again when the frames stop before any
 * announcement changed (on and off read together).
 */
export function watchMeetFramesFlowing(
  el: HTMLVideoElement,
  onChange: (flowing: boolean) => void,
  now: () => number = () => performance.now(),
): () => void {
  let stopped = false;
  let flowing = false;
  // Frame times within the last `FLOW_STALL_MS` (the longer of the two windows).
  const seen: number[] = [];
  const within = (at: number, ms: number) => seen.filter((t) => at - t < ms).length;
  const frames = (count: number) => {
    const at = now();
    for (let i = 0; i < count; i += 1) seen.push(at);
    while (seen.length > 0 && at - (seen[0] ?? at) >= FLOW_STALL_MS) seen.shift();
    if (flowing || within(at, FLOW_WINDOW_MS) < FLOW_FRAMES) return;
    flowing = true;
    onChange(true);
  };
  const stall = () => {
    if (!flowing || within(now(), FLOW_STALL_MS) >= FLOW_KEEP_FRAMES) return;
    flowing = false;
    onChange(false);
  };

  let frameId = 0;
  // The element's own decoded-frame counter is the signal #2801 measured, and
  // it counts on a tile that is still hidden (1px, transparent). Firefox leaves
  // `totalVideoFrames` at 0 for a MediaStream video but counts `mozPaintedFrames`,
  // and Safari leaves it at 0 for a frames-pipeline track. So the counter is the
  // larger of the two, and frame callbacks (which a hidden element may never
  // run) keep counting until the counter has moved once.
  const counter = () => {
    const video = el as HTMLVideoElement & { mozPaintedFrames?: number };
    const decoded = video.getVideoPlaybackQuality?.().totalVideoFrames ?? 0;
    return Math.max(decoded, video.mozPaintedFrames ?? 0);
  };
  let last = counter();
  let counterMoved = false;
  const hasCallbacks = typeof el.requestVideoFrameCallback === "function";
  if (hasCallbacks) {
    const tick: VideoFrameRequestCallback = () => {
      if (stopped) return;
      if (!counterMoved) frames(1);
      frameId = el.requestVideoFrameCallback(tick);
    };
    frameId = el.requestVideoFrameCallback(tick);
  }
  const intervalId = window.setInterval(() => {
    const next = counter();
    if (next > last) {
      counterMoved = true;
      frames(next - last);
    }
    last = next;
    stall();
  }, FLOW_POLL_MS);
  return () => {
    stopped = true;
    window.clearInterval(intervalId);
    if (hasCallbacks) el.cancelVideoFrameCallback?.(frameId);
  };
}
