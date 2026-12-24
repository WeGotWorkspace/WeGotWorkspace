import { afterEach, describe, expect, it, vi } from "vitest";
import {
  framesMainCaptureSupport,
  pickFramesCapturePath,
  readTrackFrames,
  readVideoElementFrames,
} from "@/lib/rtc/frames/frames-capture";
import { FakeFrame, installFakeProcessor } from "@/lib/rtc/frames/frames-encoder.fixture";

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("pickFramesCapturePath", () => {
  it("prefers the processor on the page, then in the worker, then the hidden video", () => {
    const none = { mainProcessor: false, workerProcessor: false, videoFrameCallback: false };
    expect(pickFramesCapturePath({ ...none, mainProcessor: true, workerProcessor: true })).toBe(
      "processor-main",
    );
    expect(
      pickFramesCapturePath({ ...none, workerProcessor: true, videoFrameCallback: true }),
    ).toBe("processor-worker");
    expect(pickFramesCapturePath({ ...none, videoFrameCallback: true })).toBe("hidden-video");
    expect(pickFramesCapturePath(none)).toBeNull();
  });

  it("detects features, not browser names", () => {
    vi.stubGlobal("navigator", { userAgent: "Safari Chrome Firefox" });
    expect(framesMainCaptureSupport(false)).toEqual({
      mainProcessor: false,
      workerProcessor: false,
      videoFrameCallback: false,
    });
    installFakeProcessor();
    expect(framesMainCaptureSupport(true)).toMatchObject({
      mainProcessor: true,
      workerProcessor: true,
    });
    class FakeVideo {}
    (FakeVideo.prototype as unknown as Record<string, unknown>).requestVideoFrameCallback = () => 0;
    vi.stubGlobal("HTMLVideoElement", FakeVideo);
    vi.stubGlobal("VideoFrame", class {});
    expect(framesMainCaptureSupport(false).videoFrameCallback).toBe(true);
  });
});

describe("readTrackFrames", () => {
  it("hands each frame over with a wall-clock capture time", async () => {
    const { controllers, tracks } = installFakeProcessor();
    const got: Array<[FakeFrame, number]> = [];
    const track = { id: "cam" } as unknown as MediaStreamTrack;
    readTrackFrames(track, {
      onFrame: (frame, capture) => got.push([frame as unknown as FakeFrame, capture]),
      onEnded: () => undefined,
    });
    expect(tracks).toEqual([track]);
    const first = new FakeFrame(1);
    controllers[0].enqueue(first);
    await flush();
    expect(got[0][0]).toBe(first);
    expect(got[0][1]).toBeGreaterThan(1e12);
  });

  it("reports the end of the track once", async () => {
    const { controllers } = installFakeProcessor();
    const ended = vi.fn();
    readTrackFrames({} as MediaStreamTrack, { onFrame: () => undefined, onEnded: ended });
    controllers[0].close();
    await flush();
    expect(ended).toHaveBeenCalledTimes(1);
  });

  it("closes frames read after stop and does not report an end", async () => {
    const { controllers } = installFakeProcessor();
    const onFrame = vi.fn();
    const ended = vi.fn();
    const capture = readTrackFrames({} as MediaStreamTrack, { onFrame, onEnded: ended });
    capture.stop();
    const late = new FakeFrame(2);
    try {
      controllers[0].enqueue(late);
    } catch {
      // The cancelled stream may refuse it; then nothing reached the reader.
      late.close();
    }
    await flush();
    expect(onFrame).not.toHaveBeenCalled();
    expect(late.closes).toBe(1);
    expect(ended).not.toHaveBeenCalled();
  });
});

describe("readVideoElementFrames", () => {
  function fakeDocument() {
    const listeners = new Map<string, () => void>();
    const video = {
      muted: false,
      playsInline: false,
      style: {} as Record<string, string>,
      srcObject: null as unknown,
      attributes: {} as Record<string, string>,
      callbacks: [] as Array<(now: number, meta: VideoFrameCallbackMetadata) => void>,
      removed: false,
      paused: false,
      setAttribute(name: string, value: string) {
        this.attributes[name] = value;
      },
      requestVideoFrameCallback(callback: (now: number, meta: VideoFrameCallbackMetadata) => void) {
        this.callbacks.push(callback);
        return this.callbacks.length;
      },
      play: () => Promise.resolve(),
      pause() {
        this.paused = true;
      },
      remove() {
        this.removed = true;
      },
    };
    const doc = {
      createElement: () => video,
      body: { appendChild: vi.fn() },
    } as unknown as Document;
    const track = {
      addEventListener: (type: string, listener: () => void) => listeners.set(type, listener),
      removeEventListener: (type: string) => listeners.delete(type),
    } as unknown as MediaStreamTrack;
    return { video, doc, track, listeners };
  }

  function paint(video: ReturnType<typeof fakeDocument>["video"], meta: object) {
    const callback = video.callbacks.shift();
    callback?.(100, { mediaTime: 0, ...meta } as VideoFrameCallbackMetadata);
  }

  it("turns each painted frame into a VideoFrame with rising timestamps", () => {
    const made: Array<{ timestamp: number }> = [];
    vi.stubGlobal("MediaStream", class {});
    vi.stubGlobal(
      "VideoFrame",
      class {
        constructor(_source: unknown, init: { timestamp: number }) {
          made.push(init);
        }
      },
    );
    const { video, doc, track } = fakeDocument();
    const captures: number[] = [];
    readVideoElementFrames(
      track,
      { onFrame: (_frame, capture) => captures.push(capture), onEnded: () => undefined },
      doc,
    );
    expect(video.attributes["aria-hidden"]).toBe("true");
    paint(video, { mediaTime: 1, captureTime: 50 });
    paint(video, { mediaTime: 1 });
    paint(video, { mediaTime: 2 });
    expect(made.map((m) => m.timestamp)).toEqual([1_000_000, 1_000_001, 2_000_000]);
    expect(captures[0]).toBeCloseTo(performance.timeOrigin + 50);
    expect(captures[1]).toBeCloseTo(performance.timeOrigin + 100);
  });

  it("removes the video on stop and reports an ended track", () => {
    vi.stubGlobal("MediaStream", class {});
    vi.stubGlobal("VideoFrame", class {});
    const first = fakeDocument();
    const capture = readVideoElementFrames(
      first.track,
      { onFrame: () => undefined, onEnded: () => undefined },
      first.doc,
    );
    capture.stop();
    expect(first.video.removed).toBe(true);
    expect(first.video.srcObject).toBeNull();
    paint(first.video, {});
    expect(first.video.callbacks).toHaveLength(0);

    const second = fakeDocument();
    const ended = vi.fn();
    readVideoElementFrames(second.track, { onFrame: () => undefined, onEnded: ended }, second.doc);
    second.listeners.get("ended")?.();
    expect(ended).toHaveBeenCalledTimes(1);
    expect(second.video.removed).toBe(true);
  });
});
