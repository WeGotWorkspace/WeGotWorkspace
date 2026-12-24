import { describe, expect, it } from "vitest";
import {
  framesCostMemory,
  probeFramesDecodable,
  probeFramesEncodable,
  type FramesCostStorage,
  type FramesDecodeCapabilities,
  type FramesEncoderSupport,
} from "@/lib/rtc/frames/frames-codec-probe";
import { FRAMES_CODEC_TUNING } from "@/lib/rtc/frames/frames-tuning";

type Answer = { supported: boolean; powerEfficient: boolean } | "throw";

/** `decodingInfo` answering per (type, contentType). Missing entries are unsupported. */
function capabilities(answers: Record<string, Answer>): FramesDecodeCapabilities & {
  asked: MediaDecodingConfiguration[];
} {
  const asked: MediaDecodingConfiguration[] = [];
  return {
    asked,
    decodingInfo(config) {
      asked.push(config);
      const answer = answers[`${config.type} ${config.video?.contentType}`] ?? {
        supported: false,
        powerEfficient: false,
      };
      if (answer === "throw") return Promise.reject(new TypeError("unsupported type"));
      return Promise.resolve({ ...answer, smooth: true } as MediaCapabilitiesDecodingInfo);
    },
  };
}

const EFFICIENT = { supported: true, powerEfficient: true };
const SOFTWARE = { supported: true, powerEfficient: false };
const VP9_FILE = 'file video/webm; codecs="vp09.00.10.08"';

describe("probeFramesDecodable", () => {
  it.each([
    ["Chrome or Safari on a Mac: VP9 power-efficient", { "webrtc video/VP9": EFFICIENT }, [0, 1]],
    ["VP9 only in software", { "webrtc video/VP9": SOFTWARE, [VP9_FILE]: SOFTWARE }, [0]],
    [
      "no webrtc type, WebM answer instead",
      { "webrtc video/VP9": "throw", [VP9_FILE]: EFFICIENT },
      [0, 1],
    ],
    [
      "Chrome without power-efficient VP8 still lists VP8",
      { "webrtc video/VP9": EFFICIENT, "webrtc video/VP8": SOFTWARE },
      [0, 1],
    ],
    ["nothing answered", {}, [0]],
  ] as const)("%s", async (_name, answers, dec) => {
    expect(await probeFramesDecodable(capabilities(answers as Record<string, Answer>))).toEqual(
      dec,
    );
  });

  it("asks at 540p and 30 fps, and never about VP8", async () => {
    const caps = capabilities({ "webrtc video/VP9": EFFICIENT });
    await probeFramesDecodable(caps);
    expect(caps.asked).toEqual([
      {
        type: "webrtc",
        video: {
          contentType: "video/VP9",
          width: 960,
          height: 540,
          framerate: 30,
          bitrate: 1_200_000,
        },
      },
    ]);
  });

  it("lists VP8 without mediaCapabilities", async () => {
    expect(await probeFramesDecodable(undefined)).toEqual([0]);
  });
});

describe("probeFramesEncodable", () => {
  function encoder(supported: (config: VideoEncoderConfig) => boolean | "throw") {
    const asked: VideoEncoderConfig[] = [];
    const support: FramesEncoderSupport & { asked: VideoEncoderConfig[] } = {
      asked,
      isConfigSupported(config) {
        asked.push(config);
        const answer = supported(config);
        if (answer === "throw") return Promise.reject(new TypeError("bad config"));
        return Promise.resolve({ supported: answer, config });
      },
    };
    return support;
  }

  it("needs L1T3 for VP9 only, realtime at the main rung", async () => {
    const support = encoder(() => true);
    expect(await probeFramesEncodable(support)).toEqual([0, 1]);
    expect(support.asked).toEqual([
      {
        codec: "vp09.00.10.08",
        width: 960,
        height: 540,
        framerate: 30,
        bitrate: 1_200_000,
        latencyMode: "realtime",
        scalabilityMode: "L1T3",
      },
      {
        codec: "vp8",
        width: 960,
        height: 540,
        framerate: 30,
        bitrate: 1_200_000,
        latencyMode: "realtime",
      },
    ]);
  });

  it("drops VP9 without L1T3, and a codec whose check throws", async () => {
    expect(await probeFramesEncodable(encoder((c) => c.codec === "vp8"))).toEqual([0]);
    expect(
      await probeFramesEncodable(encoder((c) => (c.codec === "vp8" ? "throw" : true))),
    ).toEqual([1]);
  });

  it("sends nothing without VideoEncoder", async () => {
    expect(await probeFramesEncodable(undefined)).toEqual([]);
  });
});

class MemoryStorage implements FramesCostStorage {
  readonly items = new Map<string, string>();
  failWrites = false;
  getItem(key: string) {
    return this.items.get(key) ?? null;
  }
  setItem(key: string, value: string) {
    if (this.failWrites) throw new DOMException("quota", "QuotaExceededError");
    this.items.set(key, value);
  }
}

describe("framesCostMemory", () => {
  const VP9_MAIN = { codec: 1 as const, width: 960, height: 540 };
  const VP8_SMALL = { codec: 0 as const, width: 640, height: 360 };
  const KEY = FRAMES_CODEC_TUNING.costStorageKey;

  it("remembers cost per codec and size across calls", () => {
    const storage = new MemoryStorage();
    let now = 1_000_000;
    framesCostMemory(storage, () => now).set(VP9_MAIN, 17.123);
    const again = framesCostMemory(storage, () => now);
    expect(again.get(VP9_MAIN)).toBe(17.12);
    expect(again.get(VP8_SMALL)).toBeNull();
    expect(JSON.parse(storage.getItem(KEY)!)).toEqual({
      "1:960x540": { ms: 17.12, at: 1_000_000 },
    });

    now += FRAMES_CODEC_TUNING.costMemoryMs;
    expect(again.get(VP9_MAIN)).toBeNull();
  });

  it.each([
    ["not JSON", "{"],
    ["an array", "[1,2]"],
    ["a bad key", JSON.stringify({ "9:960x540": { ms: 1, at: 0 }, nope: { ms: 1, at: 0 } })],
    ["a bad value", JSON.stringify({ "1:960x540": { ms: -1, at: 0 } })],
    ["too long", "x".repeat(5000)],
  ])("ignores stored %s", (_name, raw) => {
    const storage = new MemoryStorage();
    storage.items.set(KEY, raw);
    expect(framesCostMemory(storage, () => 0).get(VP9_MAIN)).toBeNull();
  });

  it("keeps working when storage throws or is missing", () => {
    const storage = new MemoryStorage();
    storage.failWrites = true;
    const memory = framesCostMemory(storage, () => 0);
    memory.set(VP9_MAIN, 9);
    expect(memory.get(VP9_MAIN)).toBe(9);

    const throwing: FramesCostStorage = {
      getItem: () => {
        throw new DOMException("blocked", "SecurityError");
      },
      setItem: () => {},
    };
    expect(framesCostMemory(throwing, () => 0).get(VP9_MAIN)).toBeNull();
    const none = framesCostMemory(null, () => 0);
    none.set(VP8_SMALL, 3);
    expect(none.get(VP8_SMALL)).toBe(3);
  });
});
