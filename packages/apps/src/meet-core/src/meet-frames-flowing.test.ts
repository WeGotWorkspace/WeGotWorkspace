/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  FLOW_FRAMES,
  FLOW_STALL_MS,
  watchMeetFramesFlowing,
} from "@/meet-core/src/meet-frames-flowing";

/** A video element whose frames the test presents at a chosen time. */
function frameElement() {
  const pending: VideoFrameRequestCallback[] = [];
  const el = {
    requestVideoFrameCallback: (cb: VideoFrameRequestCallback) => pending.push(cb),
    cancelVideoFrameCallback: vi.fn(),
  } as unknown as HTMLVideoElement;
  return {
    el,
    present: () => {
      for (const cb of pending.splice(0)) cb(0, {} as VideoFrameCallbackMetadata);
    },
  };
}

describe("watchMeetFramesFlowing (#2801)", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("fires once when frames arrive at a camera's pace", () => {
    let t = 0;
    const { el, present } = frameElement();
    const onFlowing = vi.fn();
    watchMeetFramesFlowing(el, onFlowing, () => t);
    for (let i = 0; i < FLOW_FRAMES; i += 1) {
      t += 66;
      present();
    }
    expect(onFlowing).toHaveBeenCalledTimes(1);
    expect(onFlowing).toHaveBeenLastCalledWith(true);
    t += 66;
    present();
    expect(onFlowing).toHaveBeenCalledTimes(1);
  });

  it("tells when flowing frames stop, and when they flow again", () => {
    vi.useFakeTimers();
    let t = 0;
    const { el, present } = frameElement();
    const onFlowing = vi.fn();
    watchMeetFramesFlowing(el, onFlowing, () => t);
    for (let i = 0; i < FLOW_FRAMES; i += 1) {
      t += 66;
      present();
    }
    expect(onFlowing).toHaveBeenLastCalledWith(true);
    // The camera goes off before any announcement changed: no frames.
    t += FLOW_STALL_MS + 300;
    vi.advanceTimersByTime(FLOW_STALL_MS + 300);
    expect(onFlowing).toHaveBeenLastCalledWith(false);
    expect(onFlowing).toHaveBeenCalledTimes(2);
    for (let i = 0; i < FLOW_FRAMES; i += 1) {
      t += 66;
      present();
    }
    expect(onFlowing).toHaveBeenLastCalledWith(true);
    expect(onFlowing).toHaveBeenCalledTimes(3);
  });

  it("ignores black frames at about one a second from a disabled track", () => {
    let t = 0;
    const { el, present } = frameElement();
    const onFlowing = vi.fn();
    watchMeetFramesFlowing(el, onFlowing, () => t);
    for (let i = 0; i < 10; i += 1) {
      t += 1000;
      present();
    }
    expect(onFlowing).not.toHaveBeenCalled();
  });

  it("stops watching when stopped", () => {
    let t = 0;
    const { el, present } = frameElement();
    const onFlowing = vi.fn();
    const stop = watchMeetFramesFlowing(el, onFlowing, () => t);
    present();
    stop();
    for (let i = 0; i < FLOW_FRAMES; i += 1) {
      t += 10;
      present();
    }
    expect(onFlowing).not.toHaveBeenCalled();
  });

  it("counts the element's frames even when frame callbacks never fire", () => {
    vi.useFakeTimers();
    let t = 0;
    let total = 0;
    const el = {
      // A hidden tile may never reach the compositor: no callback runs.
      requestVideoFrameCallback: () => 1,
      cancelVideoFrameCallback: vi.fn(),
      getVideoPlaybackQuality: () => ({ totalVideoFrames: total }),
    } as unknown as HTMLVideoElement;
    const onFlowing = vi.fn();
    watchMeetFramesFlowing(el, onFlowing, () => t);
    total = 1;
    t += 250;
    vi.advanceTimersByTime(250);
    expect(onFlowing).not.toHaveBeenCalled();
    total = 6;
    t += 250;
    vi.advanceTimersByTime(250);
    expect(onFlowing).toHaveBeenCalledTimes(1);
    expect(onFlowing).toHaveBeenLastCalledWith(true);
  });
});
