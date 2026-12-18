import { describe, expect, it } from "vitest";
import {
  FramesCodecChoice,
  framesCodecAllowed,
  framesCostLimitMs,
  framesEngine,
  framesPercentile,
  framesStepLadder,
  pickFramesCodec,
  sameFramesChoice,
  type FramesCostMemory,
  type FramesSendChoice,
  type FramesSendStep,
} from "@/lib/rtc/frames/frames-codec-choice";
import {
  FRAMES_CODEC_TUNING,
  framesCameraTuning,
  type FramesEngine,
} from "@/lib/rtc/frames/frames-tuning";
import type { FramesCodecId } from "@/lib/rtc/frames/frames-wire";

const VP8 = 0;
const VP9 = 1;
const BOTH: FramesCodecId[] = [VP8, VP9];
const VP8_ONLY: FramesCodecId[] = [VP8];

const UA = {
  chrome:
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36",
  edge: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36 Edg/143.0.0.0",
  headless:
    "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/143.0.0.0 Safari/537.36",
  androidChrome:
    "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36",
  safari:
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.6 Safari/605.1.15",
  iphone:
    "Mozilla/5.0 (iPhone; CPU iPhone OS 26_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.6 Mobile/15E148 Safari/604.1",
  iosChrome:
    "Mozilla/5.0 (iPhone; CPU iPhone OS 26_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/143.0.0.0 Mobile/15E148 Safari/604.1",
  iosFirefox:
    "Mozilla/5.0 (iPhone; CPU iPhone OS 26_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) FxiOS/146.0 Mobile/15E148 Safari/605.1.15",
  firefox: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:146.0) Gecko/20100101 Firefox/146.0",
  androidFirefox: "Mozilla/5.0 (Android 14; Mobile; rv:146.0) Gecko/146.0 Firefox/146.0",
  other: "curl/8.7.1",
};

describe("framesEngine", () => {
  it.each([
    ["chrome", "chromium"],
    ["edge", "chromium"],
    ["headless", "chromium"],
    ["androidChrome", "chromium"],
    ["safari", "webkit"],
    ["iphone", "webkit"],
    ["iosChrome", "webkit"],
    ["iosFirefox", "webkit"],
    ["firefox", "gecko"],
    ["androidFirefox", "gecko"],
    ["other", "other"],
  ] as const)("%s → %s", (browser, engine) => {
    expect(framesEngine(UA[browser])).toBe(engine);
  });

  it("trusts a Chromium brand from userAgentData", () => {
    expect(framesEngine("", [{ brand: "Not A Brand" }, { brand: "Chromium" }])).toBe("chromium");
  });
});

describe("pickFramesCodec", () => {
  type Row = {
    name: string;
    engine: FramesEngine;
    encodable?: FramesCodecId[];
    receivers: FramesCodecId[][];
    held?: FramesCodecId[];
    pick: FramesCodecId | null;
  };
  const rows: Row[] = [
    { name: "Chrome sender, all VP9", engine: "chromium", receivers: [BOTH, BOTH], pick: VP9 },
    { name: "Safari sender, all VP9", engine: "webkit", receivers: [BOTH, BOTH, BOTH], pick: VP9 },
    { name: "Firefox sender always VP8", engine: "gecko", receivers: [BOTH, BOTH], pick: VP8 },
    { name: "unknown engine sends VP8", engine: "other", receivers: [BOTH], pick: VP8 },
    {
      name: "one receiver without VP9 (a relay's child)",
      engine: "chromium",
      receivers: [BOTH, BOTH, VP8_ONLY],
      pick: VP8,
    },
    {
      name: "Safari sender, one Firefox receiver without power-efficient VP9",
      engine: "webkit",
      receivers: [BOTH, VP8_ONLY],
      pick: VP8,
    },
    {
      name: "encoder without VP9 L1T3",
      engine: "chromium",
      encodable: [VP8],
      receivers: [BOTH],
      pick: VP8,
    },
    {
      name: "VP9 held for a leaver",
      engine: "chromium",
      receivers: [BOTH],
      held: [VP9],
      pick: VP8,
    },
    { name: "no receivers yet", engine: "chromium", receivers: [], pick: VP9 },
    {
      name: "VP8 is decoded even when a dec omits it",
      engine: "chromium",
      receivers: [[VP9], []],
      pick: VP8,
    },
    { name: "no encoder at all", engine: "chromium", encodable: [], receivers: [BOTH], pick: null },
  ];

  it.each(rows)("$name", ({ engine, encodable = BOTH, receivers, held, pick }) => {
    expect(pickFramesCodec({ engine, encodable, receivers, held })).toBe(pick);
  });

  it("takes AV1 as data: a new order entry and engine list, no new rule", () => {
    const AV1 = 2 as FramesCodecId;
    const tuning = {
      ...FRAMES_CODEC_TUNING,
      order: [AV1, VP9, VP8] as FramesCodecId[],
      encodesWell: { ...FRAMES_CODEC_TUNING.encodesWell, [AV1]: ["chromium"] },
    } as unknown as typeof FRAMES_CODEC_TUNING;
    const all = [VP8, VP9, AV1] as FramesCodecId[];
    expect(pickFramesCodec({ engine: "chromium", encodable: all, receivers: [all] }, tuning)).toBe(
      AV1,
    );
    expect(pickFramesCodec({ engine: "webkit", encodable: all, receivers: [all] }, tuning)).toBe(
      VP9,
    );
    expect(
      framesCodecAllowed(AV1, { engine: "chromium", encodable: all, receivers: [BOTH] }, tuning),
    ).toBe(false);
  });
});

describe("gate helpers", () => {
  it("ladder steps VP9 → VP8 → VP8 640×360", () => {
    expect(framesStepLadder()).toEqual([
      { codec: VP9, width: 960, height: 540 },
      { codec: VP8, width: 960, height: 540 },
      { codec: VP8, width: 640, height: 360 },
    ]);
  });

  it("allows 60% of a 30 fps frame interval (#2961)", () => {
    expect(framesCostLimitMs()).toBeCloseTo(20, 3);
  });

  it("allows 60% of the camera's own frame interval, never more than the tuning's rate", () => {
    // The Galaxy A06's camera runs at 20 fps: 50 ms per frame.
    expect(framesCostLimitMs(FRAMES_CODEC_TUNING, 20)).toBeCloseTo(30, 3);
    expect(framesCostLimitMs(FRAMES_CODEC_TUNING, 60)).toBeCloseTo(20, 3);
    expect(framesCostLimitMs(FRAMES_CODEC_TUNING, 0)).toBeCloseTo(20, 3);
    expect(framesCostLimitMs(FRAMES_CODEC_TUNING, Number.NaN)).toBeCloseTo(20, 3);
  });

  it("sends VP8 only from a phone on Chromium; others keep VP9 first (#2961)", () => {
    expect(framesCameraTuning("chromium", true).order).toEqual([VP8]);
    expect(framesStepLadder(framesCameraTuning("chromium", true))).toEqual([
      { codec: VP8, width: 960, height: 540 },
      { codec: VP8, width: 640, height: 360 },
    ]);
    expect(framesCameraTuning("webkit", true)).toBe(FRAMES_CODEC_TUNING);
    expect(framesCameraTuning("chromium", false)).toBe(FRAMES_CODEC_TUNING);
  });

  it("takes the nearest-rank percentile", () => {
    expect(framesPercentile([], 0.9)).toBeNull();
    expect(framesPercentile([5], 0.9)).toBe(5);
    expect(framesPercentile([10, 1, 2, 3, 4, 5, 6, 7, 8, 9], 0.9)).toBe(9);
  });

  it("compares choices", () => {
    const vp9: FramesSendChoice = { carrier: "frames", codec: VP9, width: 960, height: 540 };
    expect(sameFramesChoice(vp9, { ...vp9 })).toBe(true);
    expect(sameFramesChoice(vp9, { ...vp9, codec: VP8 })).toBe(false);
    expect(sameFramesChoice({ carrier: "rtp" }, { carrier: "rtp" })).toBe(true);
    expect(sameFramesChoice(vp9, { carrier: "rtp" })).toBe(false);
  });
});

class Clock {
  t = 1000;
  now = () => this.t;
  advance(ms: number) {
    this.t += ms;
  }
}

class MapMemory implements FramesCostMemory {
  readonly costs = new Map<string, number>();
  key(step: FramesSendStep) {
    return `${step.codec}:${step.width}x${step.height}`;
  }
  get(step: FramesSendStep) {
    return this.costs.get(this.key(step)) ?? null;
  }
  set(step: FramesSendStep, ms: number) {
    this.costs.set(this.key(step), ms);
  }
}

const VP9_MAIN: FramesSendChoice = { carrier: "frames", codec: VP9, width: 960, height: 540 };
const VP8_MAIN: FramesSendChoice = { carrier: "frames", codec: VP8, width: 960, height: 540 };
const VP8_SMALL: FramesSendChoice = { carrier: "frames", codec: VP8, width: 640, height: 360 };
const RTP: FramesSendChoice = { carrier: "rtp" };

function setup(
  options: { engine?: FramesEngine; memory?: MapMemory; encodable?: FramesCodecId[] } = {},
) {
  const clock = new Clock();
  const memory = options.memory ?? new MapMemory();
  const choice = new FramesCodecChoice({
    engine: options.engine ?? "chromium",
    encodable: options.encodable ?? BOTH,
    memory,
    now: clock.now,
  });
  /** Encode at 30 fps for `ms` of wall time, each frame taking `cost` ms. */
  const encode = (cost: number, ms: number): FramesSendChoice => {
    let last = choice.current();
    for (let elapsed = 0; elapsed < ms; elapsed += 1000 / 30) {
      clock.advance(1000 / 30);
      const now = choice.current();
      if (now.carrier === "rtp") {
        last = choice.tick();
        continue;
      }
      last = choice.recordEncode({
        codec: now.codec,
        width: now.width,
        height: now.height,
        ms: cost,
      });
    }
    return last;
  };
  return { clock, memory, choice, encode };
}

describe("FramesCodecChoice", () => {
  it("starts on VP9 for a Chrome sender and stays there while encoding is cheap", () => {
    const { choice, encode } = setup();
    expect(choice.setReceivers([BOTH, BOTH])).toEqual(VP9_MAIN);
    expect(encode(4, 10_000)).toEqual(VP9_MAIN);
    expect(choice.costP90Ms()).toBe(4);
  });

  it("starts on VP8 for a Firefox sender", () => {
    const { choice } = setup({ engine: "gecko" });
    expect(choice.setReceivers([BOTH])).toEqual(VP8_MAIN);
  });

  describe("encode-cost gate", () => {
    it("decides nothing before the step ran 3 s", () => {
      const { choice, encode } = setup();
      choice.setReceivers([BOTH]);
      expect(encode(30, 2900)).toEqual(VP9_MAIN);
      expect(choice.costP90Ms()).toBeNull();
    });

    it("steps down VP9 → VP8 → 640×360 → RTP, 3 s per step", () => {
      const { choice, encode, memory } = setup();
      choice.setReceivers([BOTH]);
      expect(encode(30, 3100)).toEqual(VP8_MAIN);
      expect(memory.get(VP9_MAIN as FramesSendStep)).toBe(30);
      expect(encode(30, 3100)).toEqual(VP8_SMALL);
      expect(encode(30, 3100)).toEqual(RTP);
      expect(choice.tick()).toEqual(RTP);
    });

    it("reads the p90, so a few slow frames do not step down", () => {
      const { choice, clock } = setup();
      choice.setReceivers([BOTH]);
      for (let frame = 0; frame < 150; frame++) {
        clock.advance(1000 / 30);
        choice.recordEncode({ ...(VP9_MAIN as FramesSendStep), ms: frame % 20 === 0 ? 40 : 5 });
      }
      expect(choice.current()).toEqual(VP9_MAIN);
    });

    it("ignores samples of a step it no longer encodes", () => {
      const { choice, clock } = setup();
      choice.setReceivers([BOTH]);
      for (let frame = 0; frame < 150; frame++) {
        clock.advance(1000 / 30);
        choice.recordEncode({ ...(VP8_SMALL as FramesSendStep), ms: 50 });
      }
      expect(choice.current()).toEqual(VP9_MAIN);
    });

    it("starts a new call at the best step whose remembered cost fits", () => {
      const memory = new MapMemory();
      memory.set(VP9_MAIN as FramesSendStep, 25);
      const { choice } = setup({ memory });
      expect(choice.setReceivers([BOTH])).toEqual(VP8_MAIN);
    });

    it("re-probes the lowest step when every step is remembered too slow (#2835)", () => {
      const memory = new MapMemory();
      for (const step of [VP9_MAIN, VP8_MAIN, VP8_SMALL]) memory.set(step as FramesSendStep, 30);
      const { choice, encode } = setup({ memory });
      expect(choice.setReceivers([BOTH])).toEqual(VP8_SMALL);
      // Cheap now: it stays, and the memory learns the new cost.
      expect(encode(5, 11_000)).toEqual(VP8_SMALL);
      expect(memory.get(VP8_SMALL as FramesSendStep)).toBe(5);
    });

    it("goes back to RTP when the re-probe is still too slow, and stays there", () => {
      const memory = new MapMemory();
      for (const step of [VP9_MAIN, VP8_MAIN, VP8_SMALL]) memory.set(step as FramesSendStep, 25);
      const { choice, encode } = setup({ memory });
      choice.setReceivers([BOTH]);
      expect(encode(30, 3100)).toEqual(RTP);
      expect(memory.get(VP8_SMALL as FramesSendStep)).toBe(30);
      expect(encode(30, 70_000)).toEqual(RTP);
    });

    it("judges against a slower camera's own frame interval (#2961)", () => {
      const memory = new MapMemory();
      // 25 ms: over 60% of a 30 fps interval, under 60% of a 20 fps one.
      memory.set(VP9_MAIN as FramesSendStep, 25);
      const { choice, encode } = setup({ memory });
      choice.setReceivers([BOTH]);
      expect(choice.current()).toEqual(VP8_MAIN);
      expect(choice.setSourceFrameRate(20)).toEqual(VP9_MAIN);
      expect(choice.limit()).toBeCloseTo(30, 3);
      expect(encode(25, 3100)).toEqual(VP9_MAIN);
      expect(encode(35, 3100)).toEqual(VP8_MAIN);
    });

    it("steps down past a step remembered as too slow", () => {
      const memory = new MapMemory();
      memory.set(VP8_MAIN as FramesSendStep, 25);
      const { choice, encode } = setup({ memory });
      choice.setReceivers([BOTH]);
      expect(encode(30, 3100)).toEqual(VP8_SMALL);
    });
  });

  describe("stepping up", () => {
    it("steps up only when the remembered cost fits, at most once per 60 s", () => {
      const { choice, encode, memory, clock } = setup();
      choice.setReceivers([BOTH]);
      expect(encode(30, 3100)).toEqual(VP8_MAIN);
      expect(encode(30, 3100)).toEqual(VP8_SMALL);
      // VP9 and VP8 at 960×540 are remembered slow: no step up, however long it runs.
      expect(encode(5, 70_000)).toEqual(VP8_SMALL);

      // Another tab measured VP8 960×540 cheaply on this device.
      memory.set(VP8_MAIN as FramesSendStep, 8);
      clock.advance(1000);
      expect(choice.tick()).toEqual(VP8_MAIN);
      // Next step up waits 60 s after the last change.
      memory.set(VP9_MAIN as FramesSendStep, 8);
      expect(encode(5, 59_000)).toEqual(VP8_MAIN);
      expect(encode(5, 2000)).toEqual(VP9_MAIN);
    });

    it("leaves the RTP path again once a step fits", () => {
      const { choice, encode, memory, clock } = setup();
      choice.setReceivers([BOTH]);
      encode(30, 9300);
      expect(choice.current()).toEqual(RTP);
      memory.set(VP8_SMALL as FramesSendStep, 9);
      clock.advance(30_000);
      expect(choice.tick()).toEqual(RTP);
      clock.advance(30_000);
      expect(choice.tick()).toEqual(VP8_SMALL);
    });
  });

  describe("joiners", () => {
    it("moves to VP8 at once and back to VP9 30 s after the viewer left", () => {
      const { choice, clock } = setup();
      expect(choice.setReceivers([BOTH, BOTH])).toEqual(VP9_MAIN);
      expect(choice.setReceivers([BOTH, BOTH, VP8_ONLY])).toEqual(VP8_MAIN);
      clock.advance(10_000);
      expect(choice.setReceivers([BOTH, BOTH])).toEqual(VP8_MAIN);
      clock.advance(29_000);
      expect(choice.tick()).toEqual(VP8_MAIN);
      clock.advance(1000);
      expect(choice.tick()).toEqual(VP9_MAIN);
    });

    it("restarts the 30 s when another viewer without VP9 comes and goes", () => {
      const { choice, clock } = setup();
      choice.setReceivers([BOTH, VP8_ONLY]);
      choice.setReceivers([BOTH]);
      clock.advance(20_000);
      choice.setReceivers([BOTH, VP8_ONLY]);
      clock.advance(5000);
      choice.setReceivers([BOTH]);
      clock.advance(25_000);
      expect(choice.tick()).toEqual(VP8_MAIN);
      clock.advance(5000);
      expect(choice.tick()).toEqual(VP9_MAIN);
    });

    it("keeps the gate's step-down when VP9 comes back", () => {
      const { choice, encode, clock } = setup();
      choice.setReceivers([BOTH, VP8_ONLY]);
      expect(encode(30, 3100)).toEqual(VP8_SMALL);
      choice.setReceivers([BOTH]);
      clock.advance(31_000);
      expect(choice.tick()).toEqual(VP8_SMALL);
    });
  });

  it("uses the RTP path when the encoder sends nothing", () => {
    const { choice } = setup({ encodable: [] });
    expect(choice.setReceivers([BOTH])).toEqual(RTP);
  });
});
