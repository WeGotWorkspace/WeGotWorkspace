/**
 * Frames at a camera's pace (#2801): this many new frames within `FLOW_WINDOW_MS`.
 * A disabled track still sends black frames at about one a second, which must
 * not count as a camera that is back.
 */
export const FLOW_FRAMES = 4;
export const FLOW_WINDOW_MS = 1000;
/** Without frame callbacks, read the element's frame count this often. */
const FLOW_POLL_MS = 250;

/**
 * Call `onFlowing` once, when `el` presents frames at a camera's pace. Returns
 * the stop function. A tile whose camera is announced off uses this to show
 * the picture with the first frames, before the announcement that the camera
 * is on again comes in over the server.
 */
export function watchMeetFramesFlowing(
  el: HTMLVideoElement,
  onFlowing: () => void,
  now: () => number = () => performance.now(),
): () => void {
  let stopped = false;
  const seen: number[] = [];
  const frame = (count = 1): boolean => {
    const at = now();
    for (let i = 0; i < count; i += 1) seen.push(at);
    while (seen.length > 0 && at - (seen[0] ?? at) > FLOW_WINDOW_MS) seen.shift();
    if (seen.length < FLOW_FRAMES) return false;
    stopped = true;
    onFlowing();
    return true;
  };

  if (typeof el.requestVideoFrameCallback === "function") {
    let id = 0;
    const tick: VideoFrameRequestCallback = () => {
      if (stopped || frame()) return;
      id = el.requestVideoFrameCallback(tick);
    };
    id = el.requestVideoFrameCallback(tick);
    return () => {
      stopped = true;
      el.cancelVideoFrameCallback?.(id);
    };
  }

  // Without frame callbacks: new frames counted by the element.
  const total = () => el.getVideoPlaybackQuality?.().totalVideoFrames ?? 0;
  let last = total();
  const intervalId = window.setInterval(() => {
    const next = total();
    if (next > last && frame(next - last)) window.clearInterval(intervalId);
    last = next;
  }, FLOW_POLL_MS);
  return () => {
    stopped = true;
    window.clearInterval(intervalId);
  };
}
