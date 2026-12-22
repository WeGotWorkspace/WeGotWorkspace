/**
 * Frames at a camera's pace (#2801): this many new frames within `FLOW_WINDOW_MS`.
 * A disabled track still sends black frames at about one a second, which must
 * not count as a camera that is back.
 */
export const FLOW_FRAMES = 4;
export const FLOW_WINDOW_MS = 1000;
/** Flowing frames that stop for this long: the camera went off again. */
export const FLOW_STALL_MS = 1500;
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
  let lastFrame = -Infinity;
  const seen: number[] = [];
  const frames = (count: number) => {
    const at = now();
    lastFrame = at;
    if (flowing) return;
    for (let i = 0; i < count; i += 1) seen.push(at);
    while (seen.length > 0 && at - (seen[0] ?? at) > FLOW_WINDOW_MS) seen.shift();
    if (seen.length < FLOW_FRAMES) return;
    flowing = true;
    seen.length = 0;
    onChange(true);
  };
  const stall = () => {
    if (!flowing || now() - lastFrame <= FLOW_STALL_MS) return;
    flowing = false;
    onChange(false);
  };

  let frameId = 0;
  // The element's own decoded-frame counter is the signal #2801 measured, and
  // it counts on a tile that is still hidden (1px, transparent). Frame
  // callbacks run when a frame reaches the compositor, which a hidden element
  // may never do, so they only serve a browser without the counter.
  const hasCounter = typeof el.getVideoPlaybackQuality === "function";
  const hasCallbacks = !hasCounter && typeof el.requestVideoFrameCallback === "function";
  if (hasCallbacks) {
    const tick: VideoFrameRequestCallback = () => {
      if (stopped) return;
      frames(1);
      frameId = el.requestVideoFrameCallback(tick);
    };
    frameId = el.requestVideoFrameCallback(tick);
  }
  const total = () => el.getVideoPlaybackQuality?.().totalVideoFrames ?? 0;
  let last = hasCounter ? total() : 0;
  const intervalId = window.setInterval(() => {
    if (hasCounter) {
      const next = total();
      if (next > last) frames(next - last);
      last = next;
    }
    stall();
  }, FLOW_POLL_MS);
  return () => {
    stopped = true;
    window.clearInterval(intervalId);
    if (hasCallbacks) el.cancelVideoFrameCallback?.(frameId);
  };
}
