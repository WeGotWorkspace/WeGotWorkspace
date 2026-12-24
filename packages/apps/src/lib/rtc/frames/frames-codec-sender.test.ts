import { afterEach, describe, expect, it, vi } from "vitest";
import {
  FramesCodecChoice,
  framesEngine,
  type FramesCostMemory,
  type FramesSendStep,
} from "@/lib/rtc/frames/frames-codec-choice";
import {
  FramesCodecSender,
  FramesRungCost,
  browserFramesEngine,
} from "@/lib/rtc/frames/frames-codec-sender";
import { FakeFrame, fakeEncoderDeps } from "@/lib/rtc/frames/frames-encoder.fixture";
import { FramesEncoder, type FramesEncodedFrame } from "@/lib/rtc/frames/frames-encoder";
import { FramesDecoder } from "@/lib/rtc/frames/frames-decoder";
import { FramesReassembler } from "@/lib/rtc/frames/frames-reassembler";
import { FramesReceiver, type FramesStreamInfo } from "@/lib/rtc/frames/frames-receiver";
import { framesShareCodecTuning, framesShareRung } from "@/lib/rtc/frames/frames-share";
import { FRAMES_CODEC_TUNING, FRAMES_TUNING } from "@/lib/rtc/frames/frames-tuning";
import { FRAMES_CODECS, type FramesCodecId } from "@/lib/rtc/frames/frames-wire";
import { FakeFrameLedger, fakeDecoderDeps } from "@/lib/rtc/frames/test-utils/frames-fakes";

const CHROME =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36";
const SAFARI =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.6 Safari/605.1.15";
const FIREFOX =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:161.0) Gecko/20100101 Firefox/161.0";

const VP9: FramesCodecId = 1;
const VP8: FramesCodecId = 0;
const BOTH: FramesCodecId[] = [VP8, VP9];

function memory(): FramesCostMemory {
  const costs = new Map<string, number>();
  const key = (step: FramesSendStep) => `${step.codec}:${step.width}x${step.height}`;
  return {
    get: (step) => costs.get(key(step)) ?? null,
    set: (step, ms) => void costs.set(key(step), ms),
  };
}

function setup(
  options: { userAgent?: string; encodable?: FramesCodecId[]; switchOk?: boolean } = {},
) {
  const clock = { now: 0 };
  const choice = new FramesCodecChoice({
    engine: framesEngine(options.userAgent ?? CHROME),
    encodable: options.encodable ?? BOTH,
    memory: memory(),
    now: () => clock.now,
  });
  const switches: FramesSendStep[] = [];
  const reopens: Array<FramesSendStep | null> = [];
  const sender = new FramesCodecSender({
    choice,
    switchTo: async (step) => {
      switches.push(step);
      return options.switchOk ?? true;
    },
    reopen: (step) => reopens.push(step),
  });
  return { clock, choice, sender, switches, reopens };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

function encoded(
  codec: FramesCodecId,
  encodeMs: number,
  extra: Partial<FramesEncodedFrame> = {},
): FramesEncodedFrame {
  return {
    key: false,
    layer: 0,
    seq: 1,
    ref: 0,
    pieces: [],
    codec,
    rung: 0,
    configChange: false,
    capture: 0,
    width: 960,
    height: 540,
    byteLength: 100,
    encodeMs,
    ...extra,
  };
}

/** Feed a full gate window of encode times at 30 fps. */
function feed(
  sender: FramesCodecSender,
  clock: { now: number },
  codec: FramesCodecId,
  ms: number,
  first: Partial<FramesEncodedFrame> = {},
) {
  for (let index = 0; index <= 95; index++) {
    clock.now += 1000 / 30;
    sender.onFrame(encoded(codec, ms, index === 0 ? first : {}));
  }
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("FramesCodecSender: the pick", () => {
  it("opens on VP9 for a Chrome sender whose receivers all decode VP9", () => {
    const { sender, reopens } = setup();
    sender.setReceivers([BOTH, BOTH]);
    expect(sender.startStep()).toEqual({ codec: VP9, width: 960, height: 540 });
    expect(reopens).toEqual([]);
  });

  it("opens on VP9 for a Safari sender", () => {
    const { sender } = setup({ userAgent: SAFARI });
    sender.setReceivers([BOTH]);
    expect(sender.startStep()?.codec).toBe(VP9);
  });

  it("sends VP8 from Firefox, even when everyone decodes VP9", () => {
    const { sender } = setup({ userAgent: FIREFOX });
    sender.setReceivers([BOTH, BOTH]);
    expect(sender.startStep()?.codec).toBe(VP8);
  });

  it("sends VP8 when the encoder cannot send VP9 with L1T3", () => {
    const { sender } = setup({ encodable: [VP8] });
    expect(sender.startStep()?.codec).toBe(VP8);
  });

  it("reads the engine from the browser", () => {
    vi.stubGlobal("navigator", { userAgent: FIREFOX });
    expect(browserFramesEngine()).toBe("gecko");
    vi.stubGlobal("navigator", { userAgent: SAFARI, userAgentData: undefined });
    expect(browserFramesEngine()).toBe("webkit");
    vi.stubGlobal("navigator", {
      userAgent: "x",
      userAgentData: { brands: [{ brand: "Chromium" }] },
    });
    expect(browserFramesEngine()).toBe("chromium");
  });
});

describe("FramesCodecSender: fallback", () => {
  it("switches the running encoder to VP8 at once when a receiver without VP9 joins", () => {
    const { sender, switches, reopens } = setup();
    sender.setReceivers([BOTH]);
    sender.setReceivers([BOTH, [VP8]]);
    expect(switches).toEqual([{ codec: VP8, width: 960, height: 540 }]);
    expect(reopens).toEqual([]);
    expect(sender.current()).toMatchObject({ carrier: "frames", codec: VP8 });
  });

  it("goes back to VP9 only 30 s after that receiver left", () => {
    const { sender, clock, switches } = setup();
    sender.setReceivers([BOTH, [VP8]]);
    sender.setReceivers([BOTH]);
    clock.now += FRAMES_CODEC_TUNING.joinerHoldMs - 1;
    sender.tick();
    expect(sender.current()).toMatchObject({ codec: VP8 });
    clock.now += 1;
    sender.tick();
    expect(sender.current()).toMatchObject({ codec: VP9 });
    expect(switches.map((step) => step.codec)).toEqual([VP8, VP9]);
  });

  it("steps VP9 down to VP8 when encoding is too slow", () => {
    const { sender, clock, switches } = setup();
    feed(sender, clock, VP9, 20);
    expect(switches).toEqual([{ codec: VP8, width: 960, height: 540 }]);
  });

  it("does not count frames encoded before the switch against the new step", () => {
    const { sender, clock, switches } = setup();
    feed(sender, clock, VP9, 20);
    // Slow VP8 frames that are not the switch keyframe yet do not count.
    feed(sender, clock, VP8, 20);
    expect(switches).toHaveLength(1);
    // From the config-change keyframe on, they do: VP8 960 → VP8 640.
    feed(sender, clock, VP8, 20, { key: true, configChange: true });
    expect(switches.at(-1)).toEqual({ codec: VP8, width: 640, height: 360 });
  });

  it("leaves frames for the RTP path when even 640x360 VP8 is too slow", () => {
    const { sender, clock, reopens } = setup({ encodable: [VP8] });
    feed(sender, clock, VP8, 20);
    feed(sender, clock, VP8, 20, { key: true, configChange: true });
    expect(reopens).toEqual([null]);
    expect(sender.startStep()).toBeNull();
  });

  it("gates a share's frames (rung 2) on the share's own frame interval (#2639)", () => {
    const clock = { now: 0 };
    const rung = framesShareRung({
      width: 1920,
      height: 1080,
      ceilingHeight: null,
      lowData: false,
    });
    const choice = new FramesCodecChoice({
      engine: framesEngine(CHROME),
      encodable: BOTH,
      memory: memory(),
      now: () => clock.now,
      tuning: framesShareCodecTuning(rung),
    });
    const reopens: Array<FramesSendStep | null> = [];
    const switches: FramesSendStep[] = [];
    const sender = new FramesCodecSender({
      choice,
      switchTo: async (step) => {
        switches.push(step);
        return true;
      },
      reopen: (step) => reopens.push(step),
    });
    const share = (codec: FramesCodecId, ms: number, first: Partial<FramesEncodedFrame> = {}) => {
      for (let index = 0; index < 32; index++) {
        clock.now += 125;
        sender.onFrame(encoded(codec, ms, { rung: 2, ...(index === 0 ? first : {}) }));
      }
    };
    // 40 ms a frame would fail a 30 fps camera; at 8 fps it fits.
    share(VP9, 40);
    expect(switches).toEqual([]);
    expect(sender.costP90Ms()).toBe(40);
    share(VP9, 60);
    expect(switches).toEqual([{ codec: VP8, width: rung.maxWidth, height: rung.maxHeight }]);
    // The switch keyframe of the share counts from then on, as for a camera.
    share(VP8, 60, { key: true, configChange: true });
    expect(reopens).toEqual([null]);
  });

  it("opens a fresh encoder when a switch fails", async () => {
    const { sender, reopens } = setup({ switchOk: false });
    sender.setReceivers([[VP8]]);
    await flush();
    expect(reopens).toEqual([{ codec: VP8, width: 960, height: 540 }]);
  });
});

describe("FramesCodecSender: a lower relay rung (#2959)", () => {
  it("does not book encode times under the step while the encoder runs smaller", () => {
    const { sender, clock, switches, reopens } = setup();
    sender.setScaled(true);
    // A Galaxy A06 on the 320x180 relay rung, with main-size spikes in a tree's tail:
    // none of it is the step's own cost.
    feed(sender, clock, VP9, 20);
    feed(sender, clock, VP9, 20, { key: true, configChange: true });
    expect(switches).toEqual([]);
    expect(reopens).toEqual([]);
    expect(sender.current()).toMatchObject({ carrier: "frames", codec: VP9, width: 960 });
  });

  it("counts again from the config-change keyframe once back on the step's size", () => {
    const { sender, clock, switches } = setup();
    sender.setScaled(true);
    sender.setScaled(false);
    // Frames still coming out at the rung's size, before the switch keyframe, do not count.
    feed(sender, clock, VP9, 20);
    expect(switches).toEqual([]);
    feed(sender, clock, VP9, 20, { key: true, configChange: true });
    expect(switches).toEqual([{ codec: VP8, width: 960, height: 540 }]);
  });

  it("changes nothing when told the same twice", () => {
    const { sender, clock, switches } = setup();
    sender.setScaled(false);
    feed(sender, clock, VP9, 20);
    expect(switches).toEqual([{ codec: VP8, width: 960, height: 540 }]);
  });
});

describe("FramesCodecSender: close and same-size steps", () => {
  it("does not reopen when a pending switch answers false after close()", async () => {
    const choice = new FramesCodecChoice({
      engine: "chromium",
      encodable: BOTH,
      memory: memory(),
    });
    let resolve: (ok: boolean) => void = () => undefined;
    const reopens: Array<FramesSendStep | null> = [];
    const sender = new FramesCodecSender({
      choice,
      switchTo: () => new Promise<boolean>((done) => (resolve = done)),
      reopen: (step) => reopens.push(step),
    });
    sender.setReceivers([[VP8]]);
    sender.close();
    resolve(false);
    await flush();
    expect(reopens).toEqual([]);
  });

  it("leaves frames after a step that keeps the coded size", async () => {
    const deps = fakeEncoderDeps();
    const reopens: Array<FramesSendStep | null> = [];
    const switches: Array<Promise<boolean>> = [];
    const clock = { now: 0 };
    const encoder = new FramesEncoder({
      deps,
      onFrame: (frame) => sender.onFrame(frame),
    });
    const sender = new FramesCodecSender({
      choice: new FramesCodecChoice({
        engine: "chromium",
        encodable: [VP8],
        memory: memory(),
        now: () => clock.now,
      }),
      switchTo: (next) => {
        const done = encoder.setStep(next);
        switches.push(done);
        return done;
      },
      reopen: (step) => reopens.push(step),
    });
    expect(await encoder.setStep(sender.startStep()!)).toBe(true);
    await encoder.configure();

    let timestamp = 0;
    // Every frame takes 20 ms to encode, with a 640x360 camera.
    const encodeOne = () => {
      timestamp += 33_333;
      deps.clock.now += 20;
      encoder.encode(new FakeFrame(timestamp, 640, 360), timestamp / 1000);
      deps.clock.now += 20;
      deps.encoders[0].output({ layer: 0 });
      clock.now += 1000 / 30;
    };
    for (let index = 0; index < 100 && switches.length === 0; index++) encodeOne();
    expect(switches).toHaveLength(1);
    expect(await switches[0]).toBe(true);
    for (let index = 0; index < 200 && reopens.length === 0; index++) encodeOne();
    // 640x360 VP8 is the same coded size, yet the sender measured it and left frames.
    expect(reopens).toEqual([null]);
  });
});

describe("a receiver gets the chosen codec", () => {
  it("reconfigures its decoder from VP9 to VP8 at the sender's switch keyframe", async () => {
    // Sender: the choice drives a real encoder on a fake VideoEncoder.
    const deps = fakeEncoderDeps();
    const pieces: ArrayBuffer[] = [];
    const announces: FramesStreamInfo[] = [];
    let last: FramesStreamInfo | null = null;
    const encoder = new FramesEncoder({
      deps,
      onFrame: (frame) => {
        // As the link does: re-announce on vctl when codec or size changed, then send.
        const info = { sender: "alice", codec: frame.codec, w: frame.width, h: frame.height };
        if (!last || last.codec !== info.codec || last.w !== info.w || last.h !== info.h) {
          announces.push(info);
          last = info;
        }
        pieces.push(...frame.pieces);
      },
    });
    const switches: Array<Promise<boolean>> = [];
    const sender = new FramesCodecSender({
      choice: new FramesCodecChoice({ engine: "chromium", encodable: BOTH, memory: memory() }),
      switchTo: (next) => {
        const done = encoder.setStep(next);
        switches.push(done);
        return done;
      },
      reopen: () => undefined,
    });
    sender.setReceivers([BOTH]);
    expect(await encoder.setStep(sender.startStep()!)).toBe(true);
    await encoder.configure();

    // Receiver: reassembler → receiver → decoder on a fake VideoDecoder.
    const ledger = new FakeFrameLedger();
    const { deps: decoderDeps, decoders } = fakeDecoderDeps(ledger);
    const decoder = new FramesDecoder({
      deps: decoderDeps,
      onFrame: (frame) => frame.close(),
      onError: () => undefined,
    });
    const reassembler = new FramesReassembler();
    reassembler.announce(0);
    const receiver = new FramesReceiver({
      idx: 0,
      sendControl: () => undefined,
      decode: (input) => decoder.decode(input),
    });
    let seen = 0;
    const deliver = () => {
      for (const info of announces.splice(0)) receiver.announce(info, 0);
      for (const piece of pieces.splice(0)) {
        const frame = reassembler.push(piece, 0);
        if (frame) receiver.push(frame, 0);
      }
      seen = decoders[0]?.chunks.length ?? 0;
    };

    let timestamp = 0;
    const encodeOne = () => {
      timestamp += 33_333;
      encoder.encode(new FakeFrame(timestamp, 1280, 720), timestamp / 1000);
      deps.encoders[0].output({ layer: 0 });
    };
    encodeOne();
    encodeOne();
    deliver();
    expect(decoders[0].configs.map((config) => config.codec)).toEqual([FRAMES_CODECS[VP9]]);

    // A viewer without VP9 joins: the sender switches the encoder to VP8.
    sender.setReceivers([BOTH, [VP8]]);
    expect(sender.startStep()?.codec).toBe(VP8);
    expect(await switches[0]).toBe(true);
    encodeOne();
    encodeOne();
    deliver();

    expect(decoders[0].configs.map((config) => config.codec)).toEqual([
      FRAMES_CODECS[VP9],
      FRAMES_CODECS[VP8],
    ]);
    expect(receiver.stream).toMatchObject({ codec: VP8, w: 960, h: 540 });
    expect(seen).toBe(4);
    expect(receiver.stats.decoded).toBe(4);
  });
});

describe("FramesRungCost (#2638)", () => {
  it("counts the main rung alone while the small rung is off", () => {
    const cost = new FramesRungCost();
    expect(cost.add(0, 1, 5)).toEqual([5]);
    expect(cost.add(1, 1, 3)).toEqual([]);
  });

  it("counts a share's rung 2 as a main rung, and ignores unknown rungs (#2639)", () => {
    const cost = new FramesRungCost();
    expect(cost.add(2, 1, 30)).toEqual([30]);
    expect(cost.add(7, 1, 30)).toEqual([]);
  });

  it("sums both rungs of one camera frame, in either order", () => {
    const cost = new FramesRungCost();
    cost.setSmall(true);
    expect(cost.add(0, 1, 5)).toEqual([]);
    expect(cost.add(1, 1, 2)).toEqual([7]);
    expect(cost.add(1, 2, 3)).toEqual([]);
    expect(cost.add(0, 2, 6)).toEqual([9]);
  });

  it("counts a main frame alone once its small half never came", () => {
    const cost = new FramesRungCost();
    cost.setSmall(true);
    const out: number[] = [];
    for (let capture = 1; capture <= 9; capture++) out.push(...cost.add(0, capture, capture));
    expect(out).toEqual([1]);
    // A lone small half is dropped, never counted on its own.
    for (let capture = 100; capture <= 109; capture++) expect(cost.add(1, capture, 1)).toEqual([]);
  });
});

describe("FramesCodecSender: the gate counts both rungs (#2638)", () => {
  /** A gate window of camera frames, each encoded on both rungs. */
  function feedBoth(
    sender: FramesCodecSender,
    clock: { now: number },
    mainMs: number,
    smallMs: number,
  ) {
    for (let index = 0; index <= 95; index++) {
      clock.now += 1000 / 30;
      const capture = 10_000 + clock.now;
      sender.onFrame(encoded(VP9, mainMs, { capture }));
      sender.onFrame(encoded(VP9, smallMs, { capture, rung: 1, width: 320, height: 180 }));
    }
  }

  // The gate's line: 40% of a 30 fps frame interval, about 13.3 ms.
  const limit = (1000 / FRAMES_TUNING.framerate) * FRAMES_CODEC_TUNING.gateShareOfInterval;

  it("keeps the step when the main rung alone fits", () => {
    const { sender, clock, switches } = setup();
    feedBoth(sender, clock, limit - 4, 3);
    expect(switches).toEqual([]);
  });

  it("steps down when main and small together are over the line", () => {
    const { sender, clock, switches } = setup();
    sender.setSmall(true);
    feedBoth(sender, clock, limit - 4, 6);
    expect(switches).toEqual([{ codec: VP8, width: 960, height: 540 }]);
  });

  it("stops counting the small rung once it is closed", () => {
    const { sender, clock, switches } = setup();
    sender.setSmall(true);
    sender.setSmall(false);
    feedBoth(sender, clock, limit - 4, 6);
    expect(switches).toEqual([]);
  });
});
