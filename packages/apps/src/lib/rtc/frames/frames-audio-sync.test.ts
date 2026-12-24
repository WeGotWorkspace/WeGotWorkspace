import { describe, expect, it } from "vitest";
import {
  FramesAudioDelay,
  FramesAudioSync,
  framesAudioHoldMs,
  framesAudioStats,
  framesAudioExtraMs,
  framesSyncBrowser,
  type FramesAudioReceiver,
} from "@/lib/rtc/frames/frames-audio-sync";

const SAFARI_MAC =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Safari/605.1.15";
const SAFARI_IPHONE =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Mobile/15E148 Safari/604.1";
const CHROME_MAC =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36";
const CHROME_ANDROID =
  "Mozilla/5.0 (Linux; Android 15; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36";
const FIREFOX =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:146.0) Gecko/20100101 Firefox/146.0";
const FIREFOX_LINUX = "Mozilla/5.0 (X11; Linux x86_64; rv:161.0) Gecko/20100101 Firefox/161.0";
const HEADLESS_CHROMIUM =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/159.0.0.0 Safari/537.36";
const EDGE =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36 Edg/158.0.0.0";
/** Chrome on iPhone is WebKit underneath: it plays audio as Safari does. */
const CHROME_IPHONE =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/158.0.0.0 Mobile/15E148 Safari/604.1";

function report(entries: Record<string, unknown>[]): RTCStatsReport {
  return new Map(entries.map((entry, index) => [String(index), entry])) as RTCStatsReport;
}

function inbound(delaySeconds: number, emitted: number) {
  return {
    type: "inbound-rtp",
    kind: "audio",
    jitterBufferDelay: delaySeconds,
    jitterBufferEmittedCount: emitted,
  };
}

describe("framesSyncBrowser", () => {
  it("tells the browsers with their own output delay apart", () => {
    expect(framesSyncBrowser(SAFARI_MAC)).toBe("safari");
    expect(framesSyncBrowser(SAFARI_IPHONE)).toBe("safari");
    expect(framesSyncBrowser(CHROME_MAC)).toBe("chrome");
    expect(framesSyncBrowser(CHROME_ANDROID)).toBe("chrome-android");
    expect(framesSyncBrowser(FIREFOX)).toBe("firefox");
    expect(framesSyncBrowser("curl/8")).toBe("other");
  });
});

describe("framesAudioExtraMs", () => {
  it("adds the browser's correction and outputLatency where it reports more than 0", () => {
    expect(framesAudioExtraMs("safari", 0.015625)).toBeCloseTo(60 + 15.625, 6);
    expect(framesAudioExtraMs("chrome", 0.025)).toBeCloseTo(19 + 25, 6);
  });

  it("adds the browser's correction alone without outputLatency", () => {
    expect(framesAudioExtraMs("safari", 0)).toBe(60);
    expect(framesAudioExtraMs("safari", undefined)).toBe(60);
    expect(framesAudioExtraMs("chrome", 0)).toBe(19);
    expect(framesAudioExtraMs("chrome-android", null)).toBe(0);
    expect(framesAudioExtraMs("firefox", Number.NaN)).toBe(13);
    expect(framesAudioExtraMs("other", 0)).toBe(0);
  });

  // Measured in #2640 (heard at the Web Audio tap minus the stats estimate):
  // Chrome and headless Chromium about 19 ms, Firefox about 13 ms. Safari stays
  // at its #2567 value; Chrome on Android and the rest are not measured yet.
  it.each([
    ["Safari on a Mac", SAFARI_MAC, [], 60],
    ["Safari on an iPhone", SAFARI_IPHONE, [], 60],
    ["Chrome on an iPhone (WebKit)", CHROME_IPHONE, [], 60],
    ["Chrome on a Mac", CHROME_MAC, [], 19],
    ["Chrome with Client Hints brands", CHROME_MAC, [{ brand: "Chromium" }], 19],
    ["headless Chromium", HEADLESS_CHROMIUM, [], 19],
    ["Edge", EDGE, [], 19],
    ["Chrome on Android", CHROME_ANDROID, [{ brand: "Chromium" }], 0],
    ["Firefox on a Mac", FIREFOX, [], 13],
    ["Firefox on Linux", FIREFOX_LINUX, [], 13],
    ["an unknown client", "curl/8", [], 0],
  ] as const)("gives %s its own correction", (_name, userAgent, brands, ms) => {
    expect(framesAudioExtraMs(framesSyncBrowser(userAgent, brands), 0)).toBe(ms);
  });
});

describe("framesAudioStats", () => {
  it("reads the audio inbound counters and the selected pair's round trip", () => {
    const stats = framesAudioStats(
      report([
        { type: "inbound-rtp", kind: "video", jitterBufferDelay: 9, jitterBufferEmittedCount: 9 },
        inbound(1.5, 30_000),
        { type: "candidate-pair", nominated: false, currentRoundTripTime: 0.5 },
        { type: "candidate-pair", nominated: true, currentRoundTripTime: 0.04 },
      ]),
    );
    expect(stats.inbound).toEqual({ jitterBufferDelay: 1.5, jitterBufferEmittedCount: 30_000 });
    expect(stats.rttMs).toBeCloseTo(40, 6);
  });

  it("is empty without an audio inbound entry", () => {
    expect(framesAudioStats(report([]))).toEqual({ inbound: null, rttMs: null });
  });
});

describe("FramesAudioDelay", () => {
  it("adds jitter buffer, half the round trip, one packet and the output delay", () => {
    const delay = new FramesAudioDelay();
    expect(delay.sample({ jitterBufferDelay: 0, jitterBufferEmittedCount: 0 }, 40, 0)).toBeNull();
    // 48 000 samples emitted with 60 ms each on average.
    const ms = delay.sample({ jitterBufferDelay: 2880, jitterBufferEmittedCount: 48_000 }, 40, 60);
    expect(delay.jitterBufferMs).toBeCloseTo(60, 6);
    expect(ms).toBeCloseTo(60 + 20 + 20 + 60, 6);
  });

  it("uses only what was emitted since the last sample", () => {
    const delay = new FramesAudioDelay();
    delay.sample({ jitterBufferDelay: 0, jitterBufferEmittedCount: 0 }, null, 0);
    delay.sample({ jitterBufferDelay: 48_000 * 0.04, jitterBufferEmittedCount: 48_000 }, null, 0);
    expect(delay.jitterBufferMs).toBeCloseTo(40, 6);
    // The buffer grew to 120 ms over the last second.
    delay.sample(
      { jitterBufferDelay: 48_000 * 0.04 + 48_000 * 0.12, jitterBufferEmittedCount: 96_000 },
      null,
      0,
    );
    expect(delay.jitterBufferMs).toBeCloseTo(120, 6);
  });

  it("starts over when the counters go back (a new receiver)", () => {
    const delay = new FramesAudioDelay();
    delay.sample({ jitterBufferDelay: 0, jitterBufferEmittedCount: 0 }, null, 0);
    delay.sample({ jitterBufferDelay: 1920, jitterBufferEmittedCount: 48_000 }, null, 0);
    expect(
      delay.sample({ jitterBufferDelay: 1, jitterBufferEmittedCount: 100 }, null, 0),
    ).toBeNull();
    expect(
      delay.sample(
        { jitterBufferDelay: 1 + 48_000 * 0.05, jitterBufferEmittedCount: 48_100 },
        null,
        0,
      ),
    ).toBeCloseTo(50 + 20, 6);
  });

  it("keeps the last jitter value while nothing was emitted (muted)", () => {
    const delay = new FramesAudioDelay();
    delay.sample({ jitterBufferDelay: 0, jitterBufferEmittedCount: 0 }, null, 0);
    delay.sample({ jitterBufferDelay: 1920, jitterBufferEmittedCount: 48_000 }, null, 0);
    expect(
      delay.sample({ jitterBufferDelay: 1920, jitterBufferEmittedCount: 48_000 }, null, 0),
    ).toBeCloseTo(60, 6);
  });
});

describe("framesAudioHoldMs", () => {
  it("leaves audio alone while video is not slower by 15 ms or more", () => {
    expect(
      framesAudioHoldMs({ video: 50, audio: 80, jitterBufferMs: 40, current: null }),
    ).toBeNull();
    expect(
      framesAudioHoldMs({ video: 94, audio: 80, jitterBufferMs: 40, current: null }),
    ).toBeNull();
  });

  it("raises the jitter buffer by the gap when video is slower", () => {
    expect(framesAudioHoldMs({ video: 150, audio: 80, jitterBufferMs: 40, current: null })).toBe(
      110,
    );
  });

  it("stays put once audio has caught up", () => {
    // Raised to 110: the buffer now holds 110 and audio meets video at 150.
    expect(
      framesAudioHoldMs({ video: 150, audio: 150, jitterBufferMs: 110, current: 110, natural: 40 }),
    ).toBe(110);
  });

  it("lets go once video is fast again", () => {
    // Video dropped to 60: the buffer would need 20 ms, less than it holds on its own (40).
    expect(
      framesAudioHoldMs({ video: 60, audio: 150, jitterBufferMs: 110, current: 110, natural: 40 }),
    ).toBeNull();
    // Video dropped to 130: still 70 ms above the natural 40, so lower the raise.
    expect(
      framesAudioHoldMs({ video: 130, audio: 150, jitterBufferMs: 110, current: 110, natural: 40 }),
    ).toBe(90);
  });

  it("never asks for more than 400 ms", () => {
    expect(framesAudioHoldMs({ video: 900, audio: 80, jitterBufferMs: 40, current: null })).toBe(
      400,
    );
  });

  it("keeps what it has while a value is unknown", () => {
    expect(framesAudioHoldMs({ video: null, audio: 80, jitterBufferMs: 40, current: 90 })).toBe(90);
  });
});

describe("FramesAudioSync", () => {
  function receiver(withTarget: boolean) {
    const reports: RTCStatsReport[] = [];
    const fake: FramesAudioReceiver & { sets: (number | null)[] } = {
      sets: [],
      getStats: async () => reports.shift() ?? report([]),
    };
    if (withTarget) {
      let value: number | null = null;
      Object.defineProperty(fake, "jitterBufferTarget", {
        get: () => value,
        set: (next: number | null) => {
          fake.sets.push(next);
          value = next;
        },
        enumerable: true,
      });
    }
    return { fake, reports };
  }

  it("measures the audio delay and holds audio back when video is slower", async () => {
    const { fake, reports } = receiver(true);
    const sync = new FramesAudioSync({ receiver: fake, extraMs: () => 0 });
    reports.push(report([inbound(0, 0)]));
    reports.push(
      report([
        inbound(48_000 * 0.04, 48_000),
        { type: "candidate-pair", selected: true, currentRoundTripTime: 0.02 },
      ]),
    );
    expect(await sync.poll()).toBeNull();
    expect(await sync.poll()).toBeCloseTo(40 + 10 + 20, 6);
    sync.holdFor(120);
    expect(fake.sets).toEqual([90]);
    expect(sync.heldMs).toBe(90);
  });

  it("prefers the round trip the caller gives", async () => {
    const { fake, reports } = receiver(false);
    const sync = new FramesAudioSync({ receiver: fake, extraMs: () => 60 });
    reports.push(report([inbound(0, 0)]));
    reports.push(
      report([
        inbound(48_000 * 0.04, 48_000),
        { type: "candidate-pair", selected: true, currentRoundTripTime: 0.5 },
      ]),
    );
    await sync.poll(10);
    expect(await sync.poll(10)).toBeCloseTo(40 + 5 + 20 + 60, 6);
  });

  it("does nothing where the browser has no jitterBufferTarget", async () => {
    const { fake, reports } = receiver(false);
    const sync = new FramesAudioSync({ receiver: fake, extraMs: () => 0 });
    reports.push(report([inbound(0, 0)]), report([inbound(1920, 48_000)]));
    await sync.poll();
    await sync.poll();
    sync.holdFor(500);
    expect(sync.heldMs).toBeNull();
    expect("jitterBufferTarget" in fake).toBe(false);
  });

  it("keeps the last delay when getStats fails", async () => {
    const sync = new FramesAudioSync({
      receiver: { getStats: () => Promise.reject(new Error("closed")) },
      extraMs: () => 0,
    });
    expect(await sync.poll()).toBeNull();
  });
});
