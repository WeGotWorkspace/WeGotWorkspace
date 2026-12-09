import { describe, expect, it } from "vitest";
import {
  FramesCodecChoice,
  framesCostLimitMs,
  framesStepLadder,
  type FramesCostMemory,
} from "@/lib/rtc/frames/frames-codec-choice";
import {
  framesShareCodecTuning,
  framesShareRung,
  sameFramesShareRung,
} from "@/lib/rtc/frames/frames-share";
import { fitFramesSize } from "@/lib/rtc/frames/frames-encoder";
import { FRAMES_SHARE_TUNING } from "@/lib/rtc/frames/frames-tuning";

const noMemory: FramesCostMemory = { get: () => null, set: () => {} };

describe("framesShareRung (#2639)", () => {
  it("scales the short edge of a landscape screen down to 720 px, never up", () => {
    const rung = framesShareRung({
      width: 3440,
      height: 1440,
      ceilingHeight: null,
      lowData: false,
    });
    expect(rung).toEqual({
      rung: 2,
      maxWidth: FRAMES_SHARE_TUNING.maxLongEdge,
      maxHeight: 720,
      framerate: 8,
      bitrate: FRAMES_SHARE_TUNING.bitrate,
      contentHint: "detail",
      repeatIdleMs: 1000,
    });
    const box = { width: rung.maxWidth, height: rung.maxHeight };
    expect(fitFramesSize(3440, 1440, box)).toEqual({ width: 1720, height: 720 });
    expect(fitFramesSize(1920, 1080, box)).toEqual({ width: 1280, height: 720 });
    // A small window is never scaled up.
    expect(fitFramesSize(1000, 600, box)).toEqual({ width: 1000, height: 600 });
  });

  it("scales the short edge of a portrait screen, which is its width", () => {
    const rung = framesShareRung({
      width: 1080,
      height: 1920,
      ceilingHeight: null,
      lowData: false,
    });
    expect(fitFramesSize(1080, 1920, { width: rung.maxWidth, height: rung.maxHeight })).toEqual({
      width: 720,
      height: 1280,
    });
  });

  it("follows a lower admin ceiling and low-data mode: 4 fps", () => {
    expect(
      framesShareRung({ width: 1920, height: 1080, ceilingHeight: 360, lowData: false }).maxHeight,
    ).toBe(360);
    expect(
      framesShareRung({ width: 1920, height: 1080, ceilingHeight: 1080, lowData: false }).maxHeight,
    ).toBe(720);
    const low = framesShareRung({ width: 1920, height: 1080, ceilingHeight: 180, lowData: true });
    expect(low).toMatchObject({ maxHeight: 180, framerate: 4, bitrate: 150_000 });
  });

  it("tells rungs apart by what the encoder runs", () => {
    const a = framesShareRung({ width: 1920, height: 1080, ceilingHeight: null, lowData: false });
    expect(sameFramesShareRung(a, { ...a })).toBe(true);
    expect(sameFramesShareRung(a, { ...a, framerate: 4 })).toBe(false);
    expect(sameFramesShareRung(a, { ...a, maxHeight: 360 })).toBe(false);
  });
});

describe("framesShareCodecTuning (#2639)", () => {
  const rung = framesShareRung({ width: 1920, height: 1080, ceilingHeight: null, lowData: false });
  const tuning = framesShareCodecTuning(rung);

  it("keeps one size: VP9, then VP8, then the RTP path; never a smaller share", () => {
    expect(framesStepLadder(tuning)).toEqual([
      { codec: 1, width: FRAMES_SHARE_TUNING.maxLongEdge, height: 720 },
      { codec: 0, width: FRAMES_SHARE_TUNING.maxLongEdge, height: 720 },
    ]);
  });

  it("gates on the share's frame interval: 40% of 125 ms", () => {
    expect(framesCostLimitMs(tuning)).toBe(50);
    expect(tuning.gateMinSamples).toBe(12);
  });

  it("leaves frames after VP9 and VP8 both stay too slow for 3 s", () => {
    let t = 1000;
    const choice = new FramesCodecChoice({
      engine: "chromium",
      encodable: [0, 1],
      memory: noMemory,
      now: () => t,
      tuning,
    });
    /** Encode at 8 fps for up to `ms`, each frame taking `cost` ms; stops at a change. */
    const run = (cost: number, ms: number) => {
      const start = choice.current();
      for (let elapsed = 0; elapsed < ms; elapsed += 125) {
        t += 125;
        const now = choice.current();
        if (now.carrier === "rtp" || now.codec !== (start.carrier === "frames" ? start.codec : -1))
          break;
        choice.recordEncode({ codec: now.codec, width: now.width, height: now.height, ms: cost });
      }
      return choice.current();
    };
    expect(choice.setReceivers([[0, 1]])).toMatchObject({ carrier: "frames", codec: 1 });
    // 40 ms per frame fits a share at 8 fps, where a 30 fps camera would step down.
    expect(run(40, 10_000)).toMatchObject({ carrier: "frames", codec: 1 });
    expect(run(60, 10_000)).toMatchObject({ carrier: "frames", codec: 0 });
    // VP8 runs its own 3 s with 12 samples before the gate decides again.
    const before = t;
    expect(run(60, 10_000)).toEqual({ carrier: "rtp" });
    expect(t - before).toBeGreaterThanOrEqual(3000);
  });
});
