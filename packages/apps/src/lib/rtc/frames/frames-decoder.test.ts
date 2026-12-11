import { describe, expect, it } from "vitest";
import {
  FramesDecoder,
  framesDecoderConfig,
  framesOnMobile,
  type FramesDecoderFailure,
} from "@/lib/rtc/frames/frames-decoder";
import type { FramesDecodeInput } from "@/lib/rtc/frames/frames-receiver";
import { FRAMES_TUNING } from "@/lib/rtc/frames/frames-tuning";
import { FRAMES_CODECS, type FramesCodecId } from "@/lib/rtc/frames/frames-wire";
import { FakeFrameLedger, fakeDecoderDeps } from "@/lib/rtc/frames/test-utils/frames-fakes";

function input(seq: number, overrides: Partial<FramesDecodeInput> = {}): FramesDecodeInput {
  return {
    key: seq === 0,
    configChange: false,
    codec: 0,
    seq,
    capture: 1000 + seq * 33.3,
    data: new Uint8Array([1, 2, 3]),
    width: 960,
    height: 540,
    ...overrides,
  };
}

function setup(options: { sync?: boolean; preferSoftware?: boolean } = {}) {
  const ledger = new FakeFrameLedger();
  const { deps, decoders } = fakeDecoderDeps(ledger, options);
  const frames: VideoFrame[] = [];
  const errors: FramesDecoderFailure[] = [];
  const decoder = new FramesDecoder({
    deps,
    onFrame: (frame) => frames.push(frame),
    onError: (why) => errors.push(why),
    preferSoftware: options.preferSoftware,
  });
  return { ledger, decoders, frames, errors, decoder };
}

describe("FramesDecoder", () => {
  it("configures from the allow-list with optimizeForLatency", () => {
    const { decoder, decoders } = setup();
    expect(decoder.decode(input(0, { codec: 1 }))).toBe(true);
    expect(decoders[0].configs).toEqual([
      { codec: "vp09.00.10.08", optimizeForLatency: true, codedWidth: 960, codedHeight: 540 },
    ]);
    expect(framesDecoderConfig(0, 640, 360).codec).toBe(FRAMES_CODECS[0]);
  });

  it("refuses a codec id outside the allow-list without configuring anything", () => {
    const { decoder, decoders, errors } = setup();
    expect(decoder.decode(input(0, { codec: 2 as FramesCodecId }))).toBe(false);
    expect(decoders).toHaveLength(0);
    expect(errors).toEqual(["codec"]);
  });

  it("never lets a delta configure the decoder", () => {
    const { decoder, decoders, errors } = setup();
    expect(decoder.decode(input(5))).toBe(false);
    expect(decoders).toHaveLength(0);
    expect(errors).toEqual(["config"]);
  });

  it("sends chunks with the capture time in µs and the frame type", () => {
    const { decoder, decoders } = setup();
    decoder.decode(input(0));
    decoder.decode(input(1));
    expect(decoders[0].chunks.map((chunk) => [chunk.type, chunk.timestamp])).toEqual([
      ["key", 1_000_000],
      ["delta", 1_033_300],
    ]);
  });

  it("reconfigures at a keyframe with the config-change flag or another codec, not otherwise", () => {
    const { decoder, decoders } = setup();
    decoder.decode(input(0));
    decoder.decode(input(1));
    decoder.decode(input(2, { key: true }));
    expect(decoders[0].configs).toHaveLength(1);
    decoder.decode(input(3, { key: true, configChange: true, width: 640, height: 360 }));
    expect(decoders[0].configs.at(-1)).toMatchObject({ codedWidth: 640, codedHeight: 360 });
    decoder.decode(input(4, { key: true, codec: 1 }));
    expect(decoders[0].configs.at(-1)?.codec).toBe("vp09.00.10.08");
    expect(decoders[0].configs).toHaveLength(3);
    // A delta in another codec does not reconfigure: the receiver only passes decodable frames.
    decoder.decode(input(5));
    expect(decoders[0].configs).toHaveLength(3);
  });

  it("hands every decoded frame on", () => {
    const { decoder, frames } = setup();
    decoder.decode(input(0));
    decoder.decode(input(1));
    expect(frames.map((frame) => frame.timestamp)).toEqual([1_000_000, 1_033_300]);
  });

  it("resets on a decoder error and reports it; a new keyframe makes a new decoder", () => {
    const { decoder, decoders, errors } = setup();
    decoder.decode(input(0));
    decoders[0].fail();
    expect(errors).toEqual(["decoder"]);
    expect(decoders[0].state).toBe("closed");
    expect(decoder.decode(input(1))).toBe(false);
    expect(decoder.decode(input(2, { key: true }))).toBe(true);
    expect(decoders).toHaveLength(2);
  });

  it("ignores a late error from a decoder it already replaced", () => {
    const { decoder, decoders, errors } = setup();
    decoder.decode(input(0));
    decoders[0].fail();
    decoder.decode(input(1, { key: true }));
    decoders[0].fail();
    expect(errors).toEqual(["decoder"]);
  });

  it("closes late output of a replaced or closed decoder", () => {
    const { decoder, decoders, ledger, frames } = setup({ sync: false });
    decoder.decode(input(0));
    decoder.close();
    decoders[0].flush();
    expect(frames).toHaveLength(0);
    expect(ledger.open).toBe(0);
  });

  it("resets when the decode queue keeps growing", () => {
    const { decoder, errors } = setup({ sync: false });
    decoder.decode(input(0));
    for (let seq = 1; seq <= FRAMES_TUNING.maxDecodeQueue; seq += 1) decoder.decode(input(seq));
    expect(errors).toEqual([]);
    expect(decoder.decode(input(99))).toBe(false);
    expect(errors).toEqual(["queue"]);
  });

  it("treats a throwing decode() as a decoder error", () => {
    const { decoder, decoders, errors } = setup();
    decoder.decode(input(0));
    decoders[0].decode = () => {
      throw new Error("boom");
    };
    expect(decoder.decode(input(1))).toBe(false);
    expect(errors).toEqual(["decoder"]);
  });

  it("reports a failure once and drops stale deltas quietly until the next keyframe", () => {
    const { decoder, decoders, errors } = setup();
    decoder.decode(input(0));
    decoders[0].fail();
    // Deltas the page sent before it heard of the failure.
    expect(decoder.decode(input(1))).toBe(false);
    expect(decoder.decode(input(2))).toBe(false);
    expect(errors).toEqual(["decoder"]);
    expect(decoder.decode(input(3, { key: true }))).toBe(true);
    expect(decoder.decode(input(4))).toBe(true);
    // A new failure after the fresh start is reported again.
    decoders[1].fail();
    expect(errors).toEqual(["decoder", "decoder"]);
  });

  it("reports a keyframe that fails to configure even right after a failure", () => {
    const { decoder, decoders, errors } = setup();
    decoder.decode(input(0));
    decoders[0].fail();
    expect(decoder.decode(input(1, { key: true, codec: 9 as FramesCodecId }))).toBe(false);
    expect(errors).toEqual(["decoder", "codec"]);
  });

  it("decodes in software from the start on phones", () => {
    const { decoder, decoders } = setup({ preferSoftware: true });
    decoder.decode(input(0, { codec: 1 }));
    expect(decoders[0].configs[0]).toMatchObject({ hardwareAcceleration: "prefer-software" });
  });

  it("moves a stream to software after its decoder failed, from the next keyframe", () => {
    const { decoder, decoders, errors } = setup();
    decoder.decode(input(0));
    expect(decoders[0].configs[0]).not.toHaveProperty("hardwareAcceleration");
    decoders[0].fail();
    expect(errors).toEqual(["decoder"]);
    expect(decoder.decode(input(1, { key: true }))).toBe(true);
    expect(decoders[1].configs[0]).toMatchObject({ hardwareAcceleration: "prefer-software" });
    // It stays in software at the next reconfigure too.
    decoder.decode(input(2, { key: true, configChange: true }));
    expect(decoders[1].configs[1]).toMatchObject({ hardwareAcceleration: "prefer-software" });
  });

  it("stays on the default decoder for a refused codec id", () => {
    const { decoder, decoders } = setup();
    decoder.decode(input(0, { codec: 2 as FramesCodecId }));
    decoder.decode(input(1, { key: true }));
    expect(decoders[0].configs[0]).not.toHaveProperty("hardwareAcceleration");
  });
});

describe("framesOnMobile", () => {
  it("reads userAgentData.mobile first, then the user agent", () => {
    expect(framesOnMobile({ userAgentData: { mobile: true }, userAgent: "X11" })).toBe(true);
    const android =
      "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 Chrome/137.0 Mobile Safari/537.36";
    expect(framesOnMobile({ userAgent: android })).toBe(true);
    const iphone = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15";
    expect(framesOnMobile({ userAgent: iphone })).toBe(true);
    const mac = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/137.0";
    expect(framesOnMobile({ userAgent: mac, userAgentData: { mobile: false } })).toBe(false);
    expect(framesOnMobile(undefined)).toBe(false);
  });
});
