import { describe, expect, it } from "vitest";
import {
  createCanvasRenderer,
  createMainGeneratorRenderer,
  FramesGeneratorWriter,
  pickFramesRenderPath,
  swapInFramesTrack,
  swapOutFramesTrack,
} from "@/lib/rtc/frames/frames-render";
import { FakeFrameLedger, fakeGenerator } from "@/lib/rtc/frames/test-utils/frames-fakes";

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

function fakeStream(tracks: MediaStreamTrack[]) {
  const list = [...tracks];
  return {
    getTracks: () => [...list],
    getVideoTracks: () => list.filter((track) => track.kind === "video"),
    addTrack: (track: MediaStreamTrack) => list.push(track),
    removeTrack: (track: MediaStreamTrack) => {
      const at = list.indexOf(track);
      if (at >= 0) list.splice(at, 1);
    },
  } as unknown as MediaStream;
}

const track = (kind: "audio" | "video", id: string) =>
  ({ kind, id, stop: () => {} }) as unknown as MediaStreamTrack;

describe("pickFramesRenderPath", () => {
  it("prefers the main-thread generator, then the worker generator, then canvas", () => {
    const all = { mainGenerator: true, workerGenerator: true, canvasCapture: true };
    expect(pickFramesRenderPath(all)).toBe("generator-main");
    expect(pickFramesRenderPath({ ...all, mainGenerator: false })).toBe("generator-worker");
    expect(
      pickFramesRenderPath({ mainGenerator: false, workerGenerator: false, canvasCapture: true }),
    ).toBe("canvas");
    expect(
      pickFramesRenderPath({ mainGenerator: false, workerGenerator: false, canvasCapture: false }),
    ).toBeNull();
  });
});

describe("FramesGeneratorWriter", () => {
  it("lets the sink take each frame once", async () => {
    const ledger = new FakeFrameLedger();
    const generator = fakeGenerator();
    const writer = new FramesGeneratorWriter(generator.writable);
    for (let i = 0; i < 5; i += 1) {
      writer.write(ledger.frame(i));
      await settle();
    }
    expect(generator.taken).toHaveLength(5);
    expect(ledger.open).toBe(0);
    expect(ledger.doubleClosed).toBe(0);
    expect(writer.stats).toEqual({ written: 5, dropped: 0 });
  });

  it("closes frames the sink refuses", async () => {
    const ledger = new FakeFrameLedger();
    const writer = new FramesGeneratorWriter(fakeGenerator({ reject: true }).writable);
    writer.write(ledger.frame());
    await settle();
    expect(ledger.open).toBe(0);
    expect(writer.stats.dropped).toBe(1);
  });

  it("drops new frames while the sink is behind instead of queueing them", async () => {
    const ledger = new FakeFrameLedger();
    const generator = fakeGenerator({ hold: true });
    const writer = new FramesGeneratorWriter(generator.writable);
    for (let i = 0; i < 6; i += 1) writer.write(ledger.frame(i));
    await settle();
    expect(writer.stats.dropped).toBe(4);
    generator.releaseAll();
    await settle();
    generator.releaseAll();
    await settle();
    expect(ledger.open).toBe(0);
    expect(ledger.doubleClosed).toBe(0);
  });

  it("closes frames written after close", async () => {
    const ledger = new FakeFrameLedger();
    const writer = new FramesGeneratorWriter(fakeGenerator().writable);
    writer.close();
    writer.write(ledger.frame());
    await settle();
    expect(ledger.open).toBe(0);
  });
});

describe("createMainGeneratorRenderer", () => {
  it("returns the generator as the track and stops it on close", async () => {
    const ledger = new FakeFrameLedger();
    const generator = fakeGenerator();
    class FakeMstg {
      readonly kind = "video";
      readonly writable = generator.writable;
      stopped = false;
      stop() {
        this.stopped = true;
      }
    }
    const renderer = createMainGeneratorRenderer(
      FakeMstg as unknown as Parameters<typeof createMainGeneratorRenderer>[0],
    );
    expect(renderer.path).toBe("generator-main");
    renderer.write(ledger.frame());
    await settle();
    expect(generator.taken).toHaveLength(1);
    renderer.close();
    expect((renderer.track as unknown as FakeMstg).stopped).toBe(true);
  });

  it("hands its writable out once, before any page write, and then drops page writes", () => {
    const ledger = new FakeFrameLedger();
    const generator = fakeGenerator();
    class FakeMstg {
      readonly kind = "video";
      readonly writable = generator.writable;
      stop() {}
    }
    const renderer = createMainGeneratorRenderer(
      FakeMstg as unknown as Parameters<typeof createMainGeneratorRenderer>[0],
    );
    expect(renderer.takeWritable?.()).toBe(generator.writable);
    expect(renderer.takeWritable?.()).toBeNull();
    renderer.write(ledger.frame());
    expect(renderer.stats.dropped).toBe(1);
    expect(ledger.open).toBe(0);
    renderer.close();
  });

  it("keeps its writable once the page wrote into it", async () => {
    const ledger = new FakeFrameLedger();
    const generator = fakeGenerator();
    class FakeMstg {
      readonly kind = "video";
      readonly writable = generator.writable;
      stop() {}
    }
    const renderer = createMainGeneratorRenderer(
      FakeMstg as unknown as Parameters<typeof createMainGeneratorRenderer>[0],
    );
    renderer.write(ledger.frame());
    await settle();
    expect(renderer.takeWritable?.()).toBeNull();
    expect(renderer.stats.written).toBe(1);
    renderer.close();
  });

  it("throws where the browser has no MediaStreamTrackGenerator", () => {
    expect(() => createMainGeneratorRenderer(null)).toThrow();
  });
});

describe("createCanvasRenderer", () => {
  function fakeCanvas() {
    const drawn: VideoFrame[] = [];
    const videoTrack = { kind: "video", stopped: false, stop() {} } as unknown as MediaStreamTrack;
    const canvas = {
      width: 300,
      height: 150,
      getContext: () => ({ drawImage: (frame: VideoFrame) => drawn.push(frame) }),
      captureStream: () => ({ getVideoTracks: () => [videoTrack] }),
    };
    return { canvas, drawn, videoTrack };
  }

  it("draws each frame at its size and closes it", () => {
    const ledger = new FakeFrameLedger();
    const { canvas, drawn } = fakeCanvas();
    const renderer = createCanvasRenderer(
      canvas as unknown as Parameters<typeof createCanvasRenderer>[0],
    );
    renderer.write(ledger.frame(0, 640, 360));
    expect(drawn).toHaveLength(1);
    expect([canvas.width, canvas.height]).toEqual([640, 360]);
    expect(ledger.open).toBe(0);
  });

  it("closes a frame it could not draw", () => {
    const ledger = new FakeFrameLedger();
    const { canvas } = fakeCanvas();
    canvas.getContext = () => ({
      drawImage: () => {
        throw new Error("detached");
      },
    });
    const renderer = createCanvasRenderer(
      canvas as unknown as Parameters<typeof createCanvasRenderer>[0],
    );
    renderer.write(ledger.frame());
    expect(ledger.open).toBe(0);
    expect(renderer.stats.dropped).toBe(1);
  });
});

describe("swapInFramesTrack", () => {
  it("replaces the sender's video like the relay child and can swap back", () => {
    const audio = track("audio", "a");
    const direct = track("video", "direct");
    const frames = track("video", "frames");
    const stream = fakeStream([audio, direct]);

    const removed = swapInFramesTrack(stream, frames);
    expect(removed).toEqual([direct]);
    expect(stream.getTracks()).toEqual([audio, frames]);
    // A second swap-in keeps one frames track.
    swapInFramesTrack(stream, frames);
    expect(stream.getTracks()).toEqual([audio, frames]);

    swapOutFramesTrack(stream, frames, direct);
    expect(stream.getTracks()).toEqual([audio, direct]);
  });
});
