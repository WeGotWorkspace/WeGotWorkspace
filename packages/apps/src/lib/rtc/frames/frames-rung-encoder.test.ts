import { describe, expect, it } from "vitest";
import type { FramesEncodedFrame } from "@/lib/rtc/frames/frames-encoder";
import { FakeFrame, fakeEncoderDeps } from "@/lib/rtc/frames/frames-encoder.fixture";
import { FramesRungEncoder } from "@/lib/rtc/frames/frames-rung-encoder";
import { FRAMES_TUNING } from "@/lib/rtc/frames/frames-tuning";

const flush = async () => {
  for (let index = 0; index < 5; index++) await new Promise((resolve) => setTimeout(resolve, 0));
};

async function setup(
  options: { accept?: (config: VideoEncoderConfig) => boolean; codec?: 0 | 1 } = {},
) {
  const deps = fakeEncoderDeps(options.accept);
  const out: FramesEncodedFrame[] = [];
  const smallStops: string[] = [];
  const errors: Error[] = [];
  const encoder = new FramesRungEncoder({
    codec: options.codec,
    deps,
    onFrame: (frame) => out.push(frame),
    onError: (error) => errors.push(error),
    onSmallStop: (message) => smallStops.push(message),
  });
  await encoder.configure();
  return {
    deps,
    encoder,
    out,
    smallStops,
    errors,
    main: () => deps.encoders[0]!,
    small: () => deps.encoders[1]!,
  };
}

let nextTimestamp = 0;
function frame(): FakeFrame {
  nextTimestamp += 33_333;
  return new FakeFrame(nextTimestamp);
}

describe("FramesRungEncoder: the small rung", () => {
  it("encodes only the main rung until the small rung is asked for", async () => {
    const { encoder, deps } = await setup();
    const camera = frame();
    encoder.encode(camera, 1);
    expect(deps.encoders).toHaveLength(1);
    expect(camera.clones).toHaveLength(0);
    expect(camera.closes).toBe(1);
  });

  it("opens a 320x180, 150 kbps L1T3 encoder in the main rung's codec", async () => {
    const { encoder, small } = await setup({ codec: 1 });
    encoder.setSmall(true);
    await flush();
    expect(small().configs[0]).toEqual({
      codec: "vp09.00.10.08",
      width: FRAMES_TUNING.smallWidth,
      height: FRAMES_TUNING.smallHeight,
      bitrate: FRAMES_TUNING.smallBitrate,
      framerate: 30,
      latencyMode: "realtime",
      scalabilityMode: "L1T3",
    });
    expect(encoder.smallOn).toBe(true);
  });

  it("encodes every camera frame on both rungs and closes each frame once", async () => {
    const { encoder, main, small, out } = await setup();
    encoder.setSmall(true);
    await flush();
    const camera = frame();
    encoder.encode(camera, 42);
    expect(camera.closes).toBe(1);
    expect(camera.clones).toHaveLength(1);
    expect(camera.clones[0]!.closes).toBe(1);
    main().output();
    small().output();
    expect(out.map((f) => [f.rung, f.key, f.seq, f.capture, f.width])).toEqual([
      [0, true, 1, 42, 960],
      [1, true, 1, 42, 320],
    ]);
  });

  it("keeps a seq space per rung", async () => {
    const { encoder, main, small, out } = await setup();
    encoder.encode(frame(), 1);
    main().output();
    encoder.setSmall(true);
    await flush();
    encoder.encode(frame(), 2);
    main().output();
    small().output();
    expect(out.map((f) => [f.rung, f.seq])).toEqual([
      [0, 1],
      [0, 2],
      [1, 1],
    ]);
  });

  it("goes on from the small rung's last seq when it opens again (#2761)", async () => {
    const { encoder, deps, out } = await setup();
    encoder.setSmall(true);
    await flush();
    encoder.encode(frame(), 1);
    deps.encoders[1]!.output();
    encoder.encode(frame(), 2);
    deps.encoders[1]!.output();
    encoder.setSmall(false);
    encoder.setSmall(true);
    await flush();
    encoder.encode(frame(), 3);
    deps.encoders[2]!.output();
    expect(out.filter((f) => f.rung === 1).map((f) => [f.seq, f.key])).toEqual([
      [1, true],
      [2, false],
      [3, true],
    ]);
  });

  it("starts each rung after the seq it is given (#2761)", async () => {
    const deps = fakeEncoderDeps();
    const out: FramesEncodedFrame[] = [];
    const encoder = new FramesRungEncoder({
      deps,
      afterSeq: { 0: 40, 1: 7 },
      onFrame: (f) => out.push(f),
    });
    await encoder.configure();
    encoder.setSmall(true);
    await flush();
    encoder.encode(frame(), 1);
    deps.encoders[0]!.output();
    deps.encoders[1]!.output();
    expect(out.map((f) => [f.rung, f.seq])).toEqual([
      [0, 41],
      [1, 8],
    ]);
  });

  it("closes the small rung on setSmall(false) and ignores its late outputs", async () => {
    const { encoder, main, small, out } = await setup();
    encoder.setSmall(true);
    await flush();
    encoder.encode(frame(), 1);
    encoder.setSmall(false);
    expect(small().state).toBe("closed");
    main().output();
    small().output();
    expect(out.map((f) => f.rung)).toEqual([0]);
    expect(encoder.stats().small).toBeNull();
    const camera = frame();
    encoder.encode(camera, 2);
    expect(camera.clones).toHaveLength(0);
  });

  it("asks a keyframe of the rung that is named", async () => {
    const { encoder, main, small } = await setup();
    encoder.setSmall(true);
    await flush();
    encoder.encode(frame(), 1);
    main().output();
    small().output();
    encoder.requestKey(1);
    encoder.encode(frame(), 2);
    expect(main().encoded.at(-1)?.keyFrame).toBe(false);
    expect(small().encoded.at(-1)?.keyFrame).toBe(true);
  });

  it("moves the small rung to the main rung's new codec at its own size", async () => {
    const { encoder, small } = await setup({ codec: 1 });
    encoder.setSmall(true);
    await flush();
    expect(await encoder.setStep({ codec: 0, width: 640, height: 360 })).toBe(true);
    encoder.encode(frame(), 1);
    expect(small().configs.at(-1)).toMatchObject({ codec: "vp8", width: 320, height: 180 });
  });

  it("opens a small rung later in the codec the main rung switched to", async () => {
    const { encoder, small } = await setup({ codec: 1 });
    await encoder.setStep({ codec: 0, width: 960, height: 540 });
    encoder.setSmall(true);
    await flush();
    expect(small().configs[0]?.codec).toBe("vp8");
  });

  it("stops only the small rung when this browser cannot encode it", async () => {
    const { encoder, smallStops, errors, main, out } = await setup({
      accept: (config) => config.width > 320,
    });
    encoder.setSmall(true);
    await flush();
    expect(smallStops).toEqual(["codec not supported"]);
    expect(encoder.smallOn).toBe(false);
    encoder.encode(frame(), 1);
    main().output();
    expect(out.map((f) => f.rung)).toEqual([0]);
    expect(errors).toEqual([]);
  });

  it("stops only the small rung when it fails", async () => {
    const { encoder, small, smallStops, errors } = await setup();
    encoder.setSmall(true);
    await flush();
    small().fail("boom");
    expect(smallStops).toEqual(["boom"]);
    expect(errors).toEqual([]);
    expect(encoder.state).toBe("ready");
  });

  it("closes both rungs when the main rung fails", async () => {
    const { encoder, main, small, errors } = await setup();
    encoder.setSmall(true);
    await flush();
    main().fail("main broke");
    expect(errors.map((error) => error.message)).toEqual(["main broke"]);
    expect(small().state).toBe("closed");
    expect(encoder.smallOn).toBe(false);
  });

  it("reports the stats of both rungs", async () => {
    const { encoder, main, small, deps } = await setup();
    encoder.setSmall(true);
    await flush();
    encoder.encode(frame(), 1);
    deps.clock.now += 6;
    main().output();
    deps.clock.now += 2;
    small().output();
    const stats = encoder.stats();
    expect(stats.encodeMsP90).toBe(6);
    expect(stats.small).toMatchObject({ width: 320, height: 180, encodeMsP90: 8 });
  });
});

describe("FramesRungEncoder: a share's idle repeat (#2639)", () => {
  async function share(maxFramerate?: number) {
    const deps = fakeEncoderDeps();
    const out: FramesEncodedFrame[] = [];
    const encoder = new FramesRungEncoder({
      rung: 2,
      repeatIdleMs: 1000,
      maxFramerate,
      retime: (source, timestamp) =>
        new FakeFrame(timestamp, source.displayWidth, source.displayHeight),
      deps,
      onFrame: (encoded) => out.push(encoded),
    });
    await encoder.configure();
    return { deps, encoder, out, main: () => deps.encoders[0]! };
  }

  it("encodes the last screen frame again after 1 s without a new one, with a later timestamp", async () => {
    const { deps, encoder, main } = await share();
    const first = new FakeFrame(5_000_000, 1920, 1080);
    deps.clock.now = 100;
    encoder.encode(first, 1);
    // The frame itself is handed to the encoder and closed; a copy is kept.
    expect(first.closes).toBe(1);
    expect(first.clones).toHaveLength(1);
    encoder.repeatIfIdle(1099, 2);
    expect(encoder.repeats).toBe(0);
    encoder.repeatIfIdle(1100, 3);
    expect(encoder.repeats).toBe(1);
    encoder.repeatIfIdle(1500, 4);
    expect(encoder.repeats).toBe(1);
    encoder.repeatIfIdle(2100, 5);
    expect(encoder.repeats).toBe(2);
    const stamps = main().encoded.map((entry) => entry.timestamp);
    expect(stamps).toEqual([5_000_000, 6_000_000, 7_000_000]);
    // A new frame resets the idle time; closing drops the kept copy.
    deps.clock.now = 2500;
    encoder.encode(new FakeFrame(7_400_000, 1920, 1080), 6);
    encoder.repeatIfIdle(3000, 7);
    expect(encoder.repeats).toBe(2);
    const kept = first.clones[0]!;
    encoder.close();
    expect(kept.closes).toBe(1);
  });

  it("caps a 30 fps capture at 8 fps and sends the latest dropped frame once it is due", async () => {
    const { deps, encoder, main } = await share(8);
    const frames: FakeFrame[] = [];
    // One second of capture at 30 fps.
    for (let index = 0; index < 30; index += 1) {
      const next = new FakeFrame(index * 33_333, 1920, 1080);
      frames.push(next);
      deps.clock.now = index * 33.333;
      encoder.encode(next, index);
    }
    const stamps = main().encoded.map((entry) => entry.timestamp);
    expect(stamps.length).toBe(8);
    expect(stamps.slice(0, 3)).toEqual([0, 133_332, 266_664]);
    expect(encoder.capped).toBe(22);
    // Every dropped frame was closed.
    expect(frames.every((item) => item.closes === 1)).toBe(true);
    // The screen goes still on a dropped frame: it is sent once due, then not again.
    const last = frames.at(-1)!.timestamp;
    expect(stamps).not.toContain(last);
    encoder.repeatIfIdle(29 * 33.333 + 100, 31);
    expect(main().encoded).toHaveLength(8);
    encoder.repeatIfIdle(29 * 33.333 + 125, 32);
    expect(main().encoded.at(-1)?.timestamp).toBe(last);
    encoder.repeatIfIdle(29 * 33.333 + 300, 33);
    expect(main().encoded).toHaveLength(9);
    expect(encoder.repeats).toBe(0);
  });

  it("never repeats for a camera", async () => {
    const { encoder, deps } = await setup();
    encoder.encode(frame(), 1);
    encoder.repeatIfIdle(10_000, 2);
    expect(deps.encoders[0]!.encoded).toHaveLength(1);
  });
});
