/**
 * No new frame for this long: the video has stalled (#3027). A locked phone or
 * an app in the background keeps its camera track live but stops sending
 * frames, so the tile would hold the last frame, frozen. Three seconds is well
 * above a hiccup on a slow link (a lost key frame is asked for and back within
 * a second or so), so a short stall never flashes the avatar.
 */
export const FRAMES_STALL_MS = 3000;
/**
 * After a stall, two frames this close together mean the video is back. One
 * stray frame (a single late packet) does not switch the tile back for a moment.
 */
export const FRAMES_RESUME_GAP_MS = 1000;
/** The check never sleeps shorter than this, so a timer never spins. */
const MIN_CHECK_MS = 100;

/**
 * Tell `onChange(true)` when `el` has presented no new frame for
 * `FRAMES_STALL_MS`, and `onChange(false)` as soon as frames come again.
 * Returns the stop function.
 *
 * Per frame this costs one frame callback that stores a time; a single timer
 * wakes about once per `FRAMES_STALL_MS` to compare. A browser without
 * `requestVideoFrameCallback` never reports a stall. While the page is hidden
 * the browser presents no frames at all, so a hidden page never counts as a
 * stall, and the wait starts over when it shows again.
 */
export function watchMeetFramesStall(
  el: HTMLVideoElement,
  onChange: (stalled: boolean) => void,
  now: () => number = () => performance.now(),
): () => void {
  if (typeof el.requestVideoFrameCallback !== "function") return () => {};

  let stopped = false;
  let stalled = false;
  let lastFrameAt = now();
  let frameId = 0;
  let timerId = 0;

  const check = () => {
    timerId = 0;
    if (stopped || stalled) return;
    const at = now();
    if (document.hidden) lastFrameAt = at;
    const idle = at - lastFrameAt;
    if (idle >= FRAMES_STALL_MS) {
      stalled = true;
      onChange(true);
      return;
    }
    timerId = window.setTimeout(check, Math.max(MIN_CHECK_MS, FRAMES_STALL_MS - idle));
  };

  const tick: VideoFrameRequestCallback = () => {
    if (stopped) return;
    const at = now();
    if (stalled && at - lastFrameAt <= FRAMES_RESUME_GAP_MS) {
      stalled = false;
      onChange(false);
      timerId = window.setTimeout(check, FRAMES_STALL_MS);
    }
    lastFrameAt = at;
    frameId = el.requestVideoFrameCallback(tick);
  };

  frameId = el.requestVideoFrameCallback(tick);
  timerId = window.setTimeout(check, FRAMES_STALL_MS);

  return () => {
    stopped = true;
    el.cancelVideoFrameCallback?.(frameId);
    if (timerId) window.clearTimeout(timerId);
  };
}
