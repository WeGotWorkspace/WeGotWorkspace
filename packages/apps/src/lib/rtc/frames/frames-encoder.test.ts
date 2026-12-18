import { describe, expect, it } from "vitest";
import {
  FakeFrame,
  fakeEncoderDeps,
  type FakeEncoderDeps,
} from "@/lib/rtc/frames/frames-encoder.fixture";
import {
  FramesEncoder,
  fitFramesSize,
  shouldWarmFramesEncoder,
  type FramesEncodedFrame,
} from "@/lib/rtc/frames/frames-encoder";
import { FRAMES_TUNING } from "@/lib/rtc/frames/frames-tuning";
import {
  checkFramePiece,
  FRAMES_MAX_SENDABLE_BYTES,
  FRAMES_NO_REF,
} from "@/lib/rtc/frames/frames-wire";

async function setup(
  options: { accept?: (config: VideoEncoderConfig) => boolean; codec?: 0 | 1 } = {},
) {
  const deps: FakeEncoderDeps = fakeEncoderDeps(options.accept);
  const out: FramesEncodedFrame[] = [];
  const errors: Error[] = [];
  const encoder = new FramesEncoder({
    codec: options.codec,
    deps,
    onFrame: (frame) => out.push(frame),
    onError: (error) => errors.push(error),
  });
  const ready = await encoder.configure();
  return { deps, encoder, out, errors, ready, fake: () => deps.encoders[0] };
}

let nextTimestamp = 0;
function frame(width = 1280, height = 720): FakeFrame {
  nextTimestamp += 33_333;
  return new FakeFrame(nextTimestamp, width, height);
}

describe("FramesEncoder configure", () => {
  it("configures 960x540, about 1.2 Mbps, 30 fps, realtime and L1T3", async () => {
    const { ready, fake } = await setup();
    expect(ready).toEqual({ scalabilityMode: "L1T3", width: 960, height: 540 });
    expect(fake().configs[0]).toEqual({
      codec: "vp8",
      width: 960,
      height: 540,
      bitrate: 1_200_000,
      framerate: 30,
      latencyMode: "realtime",
      scalabilityMode: "L1T3",
    });
  });

  it("encodes the codec it is given", async () => {
    const { fake } = await setup({ codec: 1 });
    expect(fake().configs[0].codec).toBe("vp09.00.10.08");
  });

  it("drops L1T3 where isConfigSupported does not accept it", async () => {
    const { ready, fake } = await setup({ accept: (config) => !config.scalabilityMode });
    expect(ready?.scalabilityMode).toBeNull();
    expect(fake().configs[0].scalabilityMode).toBeUndefined();
  });

  it("asks for a share's hint, rung, rate and size, and drops the hint where refused (#2639)", async () => {
    for (const accepts of [true, false]) {
      const deps: FakeEncoderDeps = fakeEncoderDeps((config) => accepts || !config.contentHint);
      const out: FramesEncodedFrame[] = [];
      const encoder = new FramesEncoder({
        rung: 2,
        maxWidth: 3840,
        maxHeight: 720,
        bitrate: 1_200_000,
        framerate: 8,
        contentHint: "detail",
        deps,
        onFrame: (encoded) => out.push(encoded),
      });
      await encoder.configure({ width: 1920, height: 1080 });
      expect(deps.encoders[0].configs[0]).toEqual({
        codec: "vp8",
        width: 1280,
        height: 720,
        bitrate: 1_200_000,
        framerate: 8,
        latencyMode: "realtime",
        scalabilityMode: "L1T3",
        ...(accepts && { contentHint: "detail" }),
      });
      encoder.encode(frame(1920, 1080), 1);
      deps.encoders[0].output();
      expect(out.map((encoded) => encoded.rung)).toEqual([2]);
    }
  });

  it("closes and resolves null when the codec is not supported at all", async () => {
    const { ready, encoder, deps } = await setup({ accept: () => false });
    expect(ready).toBeNull();
    expect(encoder.state).toBe("closed");
    expect(deps.encoders).toHaveLength(0);
  });

  it("warms at 4 viewers, one before the tree kicks in", () => {
    expect(FRAMES_TUNING.warmAtViewers).toBe(4);
    expect(shouldWarmFramesEncoder(3)).toBe(false);
    expect(shouldWarmFramesEncoder(4)).toBe(true);
  });
});

describe("FramesEncoder output", () => {
  it("carries seq, ref, layer and capture time on every frame (L1T3 pattern)", async () => {
    const { encoder, fake, out } = await setup();
    const layers = [0, 2, 1, 2, 0, 2, 1, 2];
    for (const [index, layer] of layers.entries()) {
      encoder.encode(frame(), 1000 + index);
      fake().output({ layer });
    }
    expect(out.map((f) => [f.seq, f.ref, f.layer, f.key, f.capture])).toEqual([
      [1, FRAMES_NO_REF, 0, true, 1000],
      [2, 1, 2, false, 1001], // T2: the frame before
      [3, 1, 1, false, 1002], // T1: the T0 before it
      [4, 3, 2, false, 1003],
      [5, 1, 0, false, 1004], // T0: the previous T0
      [6, 5, 2, false, 1005],
      [7, 5, 1, false, 1006],
      [8, 7, 2, false, 1007],
    ]);
  });

  it("starts after the seq it is given and ignores one out of range (#2761)", async () => {
    for (const [afterSeq, first] of [
      [41, 42],
      [-1, 1],
      [1.5, 1],
      [2 ** 33, 1],
    ] as const) {
      const deps = fakeEncoderDeps();
      const out: FramesEncodedFrame[] = [];
      const encoder = new FramesEncoder({ deps, afterSeq, onFrame: (f) => out.push(f) });
      await encoder.configure();
      expect(encoder.lastSeq).toBe(first - 1);
      encoder.encode(frame(), 1);
      deps.encoders[0]!.output();
      expect(out.map((f) => [f.seq, f.ref, f.key])).toEqual([[first, FRAMES_NO_REF, true]]);
      expect(encoder.lastSeq).toBe(first);
    }
  });

  it("hands the frame over as wire pieces that a receiver accepts", async () => {
    const { encoder, fake, out } = await setup();
    encoder.encode(frame(), 1234.5);
    fake().output({ bytes: 40_000 });
    const [first] = out;
    expect(first.pieces).toHaveLength(3);
    expect(first.byteLength).toBe(40_000);
    for (const [index, piece] of first.pieces.entries()) {
      const check = checkFramePiece(piece);
      expect(check).toHaveProperty("header");
      if (!("header" in check)) continue;
      expect(check.header).toMatchObject({
        key: true,
        configChange: true,
        seq: 1,
        ref: FRAMES_NO_REF,
        capture: 1234.5,
        codec: 0,
        rung: 0,
        index,
        count: 3,
        length: 40_000,
      });
    }
  });

  it("chains every frame on the one before without layers", async () => {
    const { encoder, fake, out } = await setup({ accept: (config) => !config.scalabilityMode });
    for (let index = 0; index < 4; index++) {
      encoder.encode(frame(), index);
      fake().output({ layer: 2 });
    }
    expect(out.map((f) => [f.seq, f.ref, f.layer])).toEqual([
      [1, FRAMES_NO_REF, 0],
      [2, 1, 0],
      [3, 2, 0],
      [4, 3, 0],
    ]);
  });

  it("treats a delta without svc metadata as one layer on the frame before", async () => {
    const { encoder, fake, out } = await setup();
    encoder.encode(frame(), 0);
    fake().output();
    encoder.encode(frame(), 1);
    fake().output({ layer: 2 });
    encoder.encode(frame(), 2);
    fake().output({ noSvc: true });
    expect(out[2]).toMatchObject({ seq: 3, ref: 2, layer: 0 });
  });

  it("never sends a frame over what 64 pieces carry, and asks for a keyframe", async () => {
    const { encoder, fake, out } = await setup();
    encoder.encode(frame(), 0);
    fake().output();
    encoder.encode(frame(), 1);
    fake().output({ bytes: FRAMES_MAX_SENDABLE_BYTES + 1 });
    encoder.encode(frame(), 2);
    expect(fake().encoded.at(-1)?.keyFrame).toBe(true);
    fake().output();
    expect(out.map((f) => f.seq)).toEqual([1, 3]);
    expect(encoder.stats().oversize).toBe(1);
  });
});

describe("FramesEncoder size", () => {
  it("fits the camera inside the rung and never scales up", () => {
    expect(fitFramesSize(1280, 720, { width: 960, height: 540 })).toEqual({
      width: 960,
      height: 540,
    });
    expect(fitFramesSize(640, 480, { width: 960, height: 540 })).toEqual({
      width: 640,
      height: 480,
    });
    expect(fitFramesSize(1920, 1440, { width: 960, height: 540 })).toEqual({
      width: 720,
      height: 540,
    });
    expect(fitFramesSize(721, 405, { width: 960, height: 540 })).toEqual({
      width: 722,
      height: 406,
    });
  });

  it("reconfigures at a keyframe with the config-change flag when the camera changes size", async () => {
    const { encoder, fake, out } = await setup();
    encoder.encode(frame(1280, 720), 0);
    fake().output();
    encoder.encode(frame(1280, 720), 1);
    fake().output({ layer: 2 });
    encoder.encode(frame(640, 480), 2);
    expect(fake().configs.at(-1)).toMatchObject({ width: 640, height: 480 });
    expect(fake().encoded.at(-1)?.keyFrame).toBe(true);
    fake().output();
    expect(out.map((f) => [f.key, f.configChange, f.width, f.height])).toEqual([
      [true, true, 960, 540],
      [false, false, 960, 540],
      [true, true, 640, 480],
    ]);
  });

  it("does not flag a keyframe whose codec and size stayed", async () => {
    const { encoder, fake, out } = await setup();
    encoder.encode(frame(), 0);
    fake().output();
    encoder.requestKey();
    encoder.encode(frame(), 1);
    fake().output();
    expect(out[1]).toMatchObject({ key: true, configChange: false });
  });
});

describe("FramesEncoder keyframes", () => {
  it("makes one keyframe of requests within 300 ms", async () => {
    const { encoder, fake, deps } = await setup();
    encoder.encode(frame(), 0);
    fake().output();
    deps.clock.now = 1000;
    encoder.requestKey();
    deps.clock.now = 1100;
    encoder.requestKey();
    deps.clock.now = 1299;
    encoder.requestKey();
    encoder.encode(frame(), 1);
    fake().output();
    encoder.encode(frame(), 2);
    fake().output();
    expect(fake().encoded.map((e) => e.keyFrame)).toEqual([true, true, false]);
    expect(encoder.stats()).toMatchObject({ keyRequests: 1, keyCoalesced: 2, keys: 2 });

    deps.clock.now = 1300;
    encoder.requestKey();
    encoder.encode(frame(), 3);
    expect(fake().encoded.at(-1)?.keyFrame).toBe(true);
  });

  it("asks again on the next frame when rate control dropped the requested keyframe", async () => {
    const { encoder, fake, out } = await setup();
    encoder.encode(frame(), 0);
    fake().output();
    encoder.requestKey();
    encoder.encode(frame(), 1);
    fake().output({ type: "delta", layer: 2 });
    encoder.encode(frame(), 2);
    fake().output();
    encoder.encode(frame(), 3);
    fake().output({ layer: 2 });
    expect(fake().encoded.map((e) => e.keyFrame)).toEqual([true, true, true, false]);
    expect(out.map((f) => f.key)).toEqual([true, false, true, false]);
    expect(encoder.stats().keyRetries).toBe(1);
  });

  it("does not ask again for deltas of frames encoded before the keyframe request", async () => {
    const { encoder, fake } = await setup();
    encoder.encode(frame(), 0);
    fake().output();
    encoder.encode(frame(), 1);
    encoder.requestKey();
    encoder.encode(frame(), 2);
    fake().output({ layer: 2 }); // frame 1: encoded before the request
    fake().output(); // frame 2: the keyframe
    encoder.encode(frame(), 3);
    expect(fake().encoded.map((e) => e.keyFrame)).toEqual([true, false, true, false]);
    expect(encoder.stats().keyRetries).toBe(0);
  });
});

describe("FramesEncoder frames and resources", () => {
  it("closes every VideoFrame exactly once over 1,000 frames", async () => {
    const { encoder, fake, deps } = await setup();
    const frames: FakeFrame[] = [];
    for (let index = 0; index < 1000; index++) {
      const next = frame(index % 250 === 0 ? 640 : 1280, index % 250 === 0 ? 480 : 720);
      frames.push(next);
      deps.clock.now = index * 33;
      if (index % 97 === 0) encoder.requestKey();
      // Every 10th frame finds the encoder behind.
      fake().encodeQueueSize = index % 10 === 9 ? 3 : 0;
      encoder.encode(next, index);
      while (fake().queue.length > index % 3) fake().output({ layer: index % 3 });
    }
    encoder.close();
    const late = frame();
    frames.push(late);
    encoder.encode(late, 0);
    expect(frames.every((f) => f.closes === 1)).toBe(true);
    expect(encoder.stats().dropped).toBe(101);
  });

  it("closes frames that arrive before it is configured", async () => {
    const deps = fakeEncoderDeps();
    const encoder = new FramesEncoder({ deps, onFrame: () => undefined });
    const early = frame();
    encoder.encode(early, 0);
    expect(early.closes).toBe(1);
    expect(encoder.stats().dropped).toBe(1);
  });

  it("stops the VideoEncoder on close and ignores outputs still in flight", async () => {
    const { encoder, fake, out } = await setup();
    encoder.encode(frame(), 0);
    encoder.close();
    expect(fake().state).toBe("closed");
    fake().output();
    expect(out).toHaveLength(0);
    expect(encoder.stats().state).toBe("closed");
  });

  it("closes itself and reports an encoder error", async () => {
    const { encoder, fake, errors } = await setup();
    fake().fail("boom");
    expect(encoder.state).toBe("closed");
    expect(errors.map((e) => e.message)).toEqual(["boom"]);
    const after = frame();
    encoder.encode(after, 0);
    expect(after.closes).toBe(1);
  });

  it("does not open an encoder when closed while configuring", async () => {
    const deps = fakeEncoderDeps();
    const encoder = new FramesEncoder({ deps, onFrame: () => undefined });
    const pending = encoder.configure();
    encoder.close();
    expect(await pending).toBeNull();
    expect(deps.encoders).toHaveLength(0);
  });
});

describe("FramesEncoder encode time", () => {
  it("reports p50 and p90 over the last 3 s", async () => {
    const { encoder, fake, deps } = await setup();
    expect(encoder.stats().encodeMsP50).toBeNull();
    // An old slow sample falls out of the window.
    deps.clock.now = 0;
    encoder.encode(frame(), 0);
    deps.clock.now = 500;
    fake().output();
    for (let index = 1; index <= 10; index++) {
      deps.clock.now = 4000 + index * 100;
      encoder.encode(frame(), index);
      deps.clock.now += index;
      fake().output({ layer: 2 });
    }
    expect(encoder.stats()).toMatchObject({ encodeMsP50: 5, encodeMsP90: 9 });
  });
});

describe("FramesEncoder setStep (#2637)", () => {
  it("switches codec at the next frame: a keyframe with the config-change flag", async () => {
    const { encoder, out, fake } = await setup();
    encoder.encode(frame(), 1);
    fake().output();
    encoder.encode(frame(), 2);
    fake().output({ layer: 2 });

    expect(await encoder.setStep({ codec: 1, width: 960, height: 540 })).toBe(true);
    encoder.encode(frame(), 3);
    fake().output();

    expect(fake().configs.at(-1)).toMatchObject({
      codec: "vp09.00.10.08",
      width: 960,
      height: 540,
      scalabilityMode: "L1T3",
    });
    expect(fake().encoded.at(-1)?.keyFrame).toBe(true);
    const switched = out.at(-1)!;
    expect(switched).toMatchObject({ key: true, configChange: true, codec: 1, ref: FRAMES_NO_REF });
    const check = checkFramePiece(switched.pieces[0]);
    expect("header" in check && check.header).toMatchObject({ codec: 1, configChange: true });
    expect(encoder.stats().codec).toBe(1);
  });

  it("tags a frame encoded before the switch with the codec it was encoded with", async () => {
    const { encoder, out, fake } = await setup({ codec: 1 });
    encoder.encode(frame(), 1);
    fake().output();
    encoder.encode(frame(), 2);
    await encoder.setStep({ codec: 0, width: 960, height: 540 });
    encoder.encode(frame(), 3);
    fake().output({ layer: 2 });
    fake().output();
    expect(out.map((entry) => [entry.codec, entry.key, entry.configChange])).toEqual([
      [1, true, true],
      [1, false, false],
      [0, true, true],
    ]);
  });

  it("steps down in size within one codec", async () => {
    const { encoder, out, fake } = await setup();
    encoder.encode(frame(), 1);
    fake().output();
    await encoder.setStep({ codec: 0, width: 640, height: 360 });
    encoder.encode(frame(), 2);
    fake().output();
    expect(out.at(-1)).toMatchObject({ codec: 0, width: 640, height: 360, configChange: true });
  });

  it("runs a relay rung's bitrate, and its own again on a step without one (#2936)", async () => {
    const { encoder, fake } = await setup();
    encoder.encode(frame(), 1);
    fake().output();
    await encoder.setStep({ codec: 0, width: 640, height: 360, bitrate: 500_000 });
    encoder.encode(frame(), 2);
    fake().output();
    expect(fake().configs.at(-1)).toMatchObject({ width: 640, height: 360, bitrate: 500_000 });
    // A camera resize keeps the step's bitrate.
    encoder.encode(frame(1280, 720), 3);
    fake().output();
    expect(fake().configs.at(-1)).toMatchObject({ bitrate: 500_000 });
    await encoder.setStep({ codec: 0, width: 960, height: 540 });
    encoder.encode(frame(), 4);
    fake().output();
    expect(fake().configs.at(-1)).toMatchObject({ bitrate: FRAMES_TUNING.mainBitrate });
  });

  it("flags the step's keyframe as a config change even when the size stays the same", async () => {
    const { encoder, out, fake } = await setup();
    encoder.encode(frame(640, 360), 1);
    fake().output();
    await encoder.setStep({ codec: 0, width: 640, height: 360 });
    encoder.encode(frame(640, 360), 2);
    fake().output();
    encoder.requestKey();
    encoder.encode(frame(640, 360), 3);
    fake().output();
    expect(out.map((entry) => [entry.key, entry.configChange])).toEqual([
      [true, true],
      [true, true],
      [true, false],
    ]);
  });

  it("still flags the switch when rate control drops the step's keyframe", async () => {
    const { encoder, out, fake } = await setup();
    encoder.encode(frame(640, 360), 1);
    fake().output();
    await encoder.setStep({ codec: 0, width: 640, height: 360 });
    encoder.encode(frame(640, 360), 2);
    fake().output({ type: "delta" });
    encoder.encode(frame(640, 360), 3);
    fake().output();
    expect(out.map((entry) => [entry.key, entry.configChange])).toEqual([
      [true, true],
      [false, false],
      [true, true],
    ]);
  });

  it("still flags the switch when the step's keyframe was too big to send", async () => {
    const { encoder, out, fake } = await setup();
    encoder.encode(frame(), 1);
    fake().output();
    await encoder.setStep({ codec: 1, width: 960, height: 540 });
    encoder.encode(frame(), 2);
    fake().output({ bytes: FRAMES_MAX_SENDABLE_BYTES + 1 });
    encoder.encode(frame(), 3);
    expect(fake().encoded.at(-1)?.keyFrame).toBe(true);
    fake().output();
    expect(out.map((entry) => [entry.codec, entry.key, entry.configChange])).toEqual([
      [0, true, true],
      [1, true, true],
    ]);
  });

  it("keeps its codec when the new one cannot be encoded", async () => {
    const { encoder, out, fake } = await setup({
      accept: (config) => config.codec === "vp8",
    });
    expect(await encoder.setStep({ codec: 1, width: 960, height: 540 })).toBe(false);
    encoder.encode(frame(), 1);
    fake().output();
    expect(fake().configs).toHaveLength(1);
    expect(out.at(-1)?.codec).toBe(0);
  });

  it("drops an older switch that a newer one overtook", async () => {
    const { encoder, out, fake } = await setup();
    const first = encoder.setStep({ codec: 1, width: 960, height: 540 });
    const second = encoder.setStep({ codec: 0, width: 640, height: 360 });
    expect(await first).toBe(false);
    expect(await second).toBe(true);
    encoder.encode(frame(), 1);
    fake().output();
    expect(out.at(-1)).toMatchObject({ codec: 0, width: 640 });
  });

  it("starts on a step set before it is configured", async () => {
    const deps = fakeEncoderDeps();
    const encoder = new FramesEncoder({ deps, onFrame: () => undefined });
    expect(await encoder.setStep({ codec: 1, width: 640, height: 360 })).toBe(true);
    await encoder.configure();
    expect(deps.encoders[0].configs[0]).toMatchObject({
      codec: "vp09.00.10.08",
      width: 640,
      height: 360,
    });
  });

  it("reports the encode time of each output", async () => {
    const { encoder, out, fake, deps } = await setup();
    deps.clock.now = 100;
    encoder.encode(frame(), 1);
    deps.clock.now = 108;
    fake().output();
    expect(out.at(-1)?.encodeMs).toBe(8);
  });
});
