/**
 * @vitest-environment jsdom
 */
import { act, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MeetStreamVideo } from "@/meet-core/src/meet-stream-video";

/** Frame callbacks the test presents by hand; counts how many were asked for. */
function stubFrameCallbacks() {
  const pending: VideoFrameRequestCallback[] = [];
  let asked = 0;
  const proto = HTMLVideoElement.prototype as HTMLVideoElement & {
    requestVideoFrameCallback?: (cb: VideoFrameRequestCallback) => number;
    cancelVideoFrameCallback?: (id: number) => void;
  };
  const request = proto.requestVideoFrameCallback;
  const cancel = proto.cancelVideoFrameCallback;
  proto.requestVideoFrameCallback = (cb) => {
    asked += 1;
    return pending.push(cb);
  };
  proto.cancelVideoFrameCallback = () => undefined;
  return {
    present: () => {
      for (const frame of pending.splice(0)) frame(0, {} as VideoFrameCallbackMetadata);
    },
    waiting: () => pending.length,
    asked: () => asked,
    restore: () => {
      proto.requestVideoFrameCallback = request;
      proto.cancelVideoFrameCallback = cancel;
    },
  };
}

const stream = {
  getTracks: () => [],
  addEventListener: () => undefined,
  removeEventListener: () => undefined,
} as unknown as MediaStream;

describe("MeetStreamVideo blank-frame watch", () => {
  let frames: ReturnType<typeof stubFrameCallbacks>;
  let width: ReturnType<typeof vi.spyOn>;
  let size = 640;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(() => Promise.resolve());
    frames = stubFrameCallbacks();
    size = 640;
    width = vi
      .spyOn(HTMLVideoElement.prototype, "videoWidth", "get")
      .mockImplementation(() => size);
    vi.spyOn(HTMLVideoElement.prototype, "videoHeight", "get").mockImplementation(() => size);
    vi.spyOn(HTMLMediaElement.prototype, "readyState", "get").mockReturnValue(
      HTMLMediaElement.HAVE_CURRENT_DATA,
    );
  });

  afterEach(() => {
    frames.restore();
    width.mockRestore();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("tells the tile about good frames once and waits between looks", () => {
    const viable = vi.fn();
    render(<MeetStreamVideo stream={stream} onPresentationViable={viable} />);
    act(() => frames.present());
    expect(viable).toHaveBeenCalledTimes(1);
    expect(viable).toHaveBeenLastCalledWith(true);
    // No frame callback until the recheck delay has passed.
    expect(frames.waiting()).toBe(0);
    act(() => vi.advanceTimersByTime(300));
    expect(frames.waiting()).toBe(1);
    act(() => frames.present());
    act(() => vi.advanceTimersByTime(300));
    act(() => frames.present());
    // Still good: the tile heard it once.
    expect(viable).toHaveBeenCalledTimes(1);
  });

  it("looks at every frame once frames are blank and turns the tile off after 12", () => {
    const viable = vi.fn();
    render(<MeetStreamVideo stream={stream} onPresentationViable={viable} />);
    act(() => frames.present());
    act(() => vi.advanceTimersByTime(300));
    size = 0;
    const askedBefore = frames.asked();
    for (let i = 0; i < 11; i += 1) act(() => frames.present());
    // Each blank frame asks for the next one at once (no recheck delay).
    expect(frames.asked() - askedBefore).toBe(11);
    expect(viable).not.toHaveBeenCalledWith(false);
    act(() => frames.present());
    expect(viable).toHaveBeenLastCalledWith(false);
    // The picture comes back: the tile hears it.
    size = 640;
    act(() => frames.present());
    expect(viable).toHaveBeenLastCalledWith(true);
  });
});
