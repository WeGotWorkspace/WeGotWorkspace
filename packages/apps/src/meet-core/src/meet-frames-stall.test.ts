/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  FRAMES_RESUME_GAP_MS,
  FRAMES_STALL_MS,
  watchMeetFramesStall,
} from "@/meet-core/src/meet-frames-stall";

/** A video element whose frames the test presents at a chosen time. */
function frameElement() {
  const pending: VideoFrameRequestCallback[] = [];
  const cancel = vi.fn();
  const el = {
    requestVideoFrameCallback: (cb: VideoFrameRequestCallback) => pending.push(cb),
    cancelVideoFrameCallback: cancel,
  } as unknown as HTMLVideoElement;
  return {
    el,
    cancel,
    pending,
    present: () => {
      for (const cb of pending.splice(0)) cb(0, {} as VideoFrameCallbackMetadata);
    },
  };
}

describe("watchMeetFramesStall (#3027)", () => {
  let t = 0;
  const now = () => t;
  /** Move the clock and the timers together. */
  const advance = (ms: number) => {
    t += ms;
    vi.advanceTimersByTime(ms);
  };
  /** Frames at a camera's pace for `ms`. */
  const play = (present: () => void, ms: number) => {
    for (let spent = 0; spent < ms; spent += 33) {
      advance(33);
      present();
    }
  };

  beforeEach(() => {
    vi.useFakeTimers();
    t = 0;
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("stays quiet while frames come", () => {
    const { el, present } = frameElement();
    const onChange = vi.fn();
    watchMeetFramesStall(el, onChange, now);
    play(present, FRAMES_STALL_MS * 3);
    expect(onChange).not.toHaveBeenCalled();
  });

  it("tells a stall once no frame came for the threshold", () => {
    const { el, present } = frameElement();
    const onChange = vi.fn();
    watchMeetFramesStall(el, onChange, now);
    play(present, 1000);
    advance(FRAMES_STALL_MS - 100);
    expect(onChange).not.toHaveBeenCalled();
    advance(200);
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenLastCalledWith(true);
    advance(FRAMES_STALL_MS * 2);
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it("does not flash on a hiccup shorter than the threshold", () => {
    const { el, present } = frameElement();
    const onChange = vi.fn();
    watchMeetFramesStall(el, onChange, now);
    for (let i = 0; i < 4; i += 1) {
      play(present, 500);
      advance(FRAMES_STALL_MS - 500);
    }
    play(present, 500);
    expect(onChange).not.toHaveBeenCalled();
  });

  it("goes back to video as soon as frames come again", () => {
    const { el, present } = frameElement();
    const onChange = vi.fn();
    watchMeetFramesStall(el, onChange, now);
    advance(FRAMES_STALL_MS + 100);
    expect(onChange).toHaveBeenLastCalledWith(true);
    // One stray frame long after the last does not switch back.
    present();
    expect(onChange).toHaveBeenCalledTimes(1);
    advance(33);
    present();
    expect(onChange).toHaveBeenCalledTimes(2);
    expect(onChange).toHaveBeenLastCalledWith(false);
    // And a second stall is told again.
    advance(FRAMES_STALL_MS + 100);
    expect(onChange).toHaveBeenCalledTimes(3);
    expect(onChange).toHaveBeenLastCalledWith(true);
  });

  it("needs the second frame within the resume gap", () => {
    const { el, present } = frameElement();
    const onChange = vi.fn();
    watchMeetFramesStall(el, onChange, now);
    advance(FRAMES_STALL_MS + 100);
    present();
    t += FRAMES_RESUME_GAP_MS + 1;
    present();
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it("never counts a hidden page as a stall", () => {
    const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
    const { el, present } = frameElement();
    const onChange = vi.fn();
    watchMeetFramesStall(el, onChange, now);
    advance(FRAMES_STALL_MS * 4);
    expect(onChange).not.toHaveBeenCalled();
    // Shown again: the wait starts over, and frames that come in time keep it quiet.
    hidden.mockReturnValue(false);
    advance(FRAMES_STALL_MS - 200);
    play(present, 500);
    expect(onChange).not.toHaveBeenCalled();
  });

  it("never stalls without requestVideoFrameCallback", () => {
    const el = {} as HTMLVideoElement;
    const onChange = vi.fn();
    const stop = watchMeetFramesStall(el, onChange, now);
    advance(FRAMES_STALL_MS * 4);
    expect(onChange).not.toHaveBeenCalled();
    stop();
  });

  it("stops its callback and timer", () => {
    const { el, cancel, present, pending } = frameElement();
    const onChange = vi.fn();
    const stop = watchMeetFramesStall(el, onChange, now);
    present();
    stop();
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
    present();
    expect(pending).toHaveLength(0);
    advance(FRAMES_STALL_MS * 2);
    expect(onChange).not.toHaveBeenCalled();
  });
});
