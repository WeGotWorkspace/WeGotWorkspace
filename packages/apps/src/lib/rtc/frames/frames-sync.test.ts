import { describe, expect, it } from "vitest";
import {
  FramesSync,
  FramesSyncTarget,
  framesPercentile,
  type FramesSyncFrame,
} from "@/lib/rtc/frames/frames-sync";

/** A frame with a capture time on the sender's clock (ms) that records its close. */
class Frame implements FramesSyncFrame {
  readonly timestamp: number;
  closed = 0;
  constructor(readonly captureMs: number) {
    this.timestamp = captureMs * 1000;
  }
  close(): void {
    this.closed += 1;
  }
}

const SKEW = 50_000; // the sender's clock runs 50 s ahead of this one

function setup(audio: number | null = null) {
  const shown: { frame: Frame; at: number }[] = [];
  let now = 0;
  const sync = new FramesSync<Frame>({ show: (frame) => shown.push({ frame, at: now }) });
  sync.setOffset(SKEW);
  sync.setAudioDelay(audio);
  /** Decode a frame captured at local `capture` after `delay` ms. */
  const decode = (capture: number, delay: number): Frame => {
    const frame = new Frame(capture + SKEW);
    now = capture + delay;
    sync.push(frame, now);
    return frame;
  };
  /** Advance to `to`, releasing at every ms in between as a timer would. */
  const run = (to: number) => {
    for (; now < to;) {
      now += 1;
      sync.release(now);
    }
  };
  return { sync, shown, decode, run, setNow: (at: number) => (now = at) };
}

describe("framesPercentile", () => {
  it("takes the nearest rank", () => {
    expect(framesPercentile([], 0.9)).toBeNull();
    expect(framesPercentile([5], 0.9)).toBe(5);
    const values = Array.from({ length: 10 }, (_, index) => index + 1);
    expect(framesPercentile(values, 0.9)).toBe(9);
    expect(framesPercentile(values, 0.5)).toBe(5);
  });
});

describe("FramesSyncTarget", () => {
  it("is the larger of the video p90 and the audio delay", () => {
    const target = new FramesSyncTarget();
    for (let index = 0; index < 10; index += 1) target.videoSample(30 + index, index * 33);
    expect(target.wanted(330)).toBe(38);
    target.setAudioDelay(80);
    expect(target.wanted(330)).toBe(80);
    target.setAudioDelay(10);
    expect(target.wanted(330)).toBe(38);
  });

  it("forgets video samples older than 3 s", () => {
    const target = new FramesSyncTarget();
    target.videoSample(200, 0);
    target.videoSample(40, 3000);
    expect(target.wanted(3000)).toBe(200);
    expect(target.wanted(3001)).toBe(40);
  });

  it("follows at once while settling, then slews at most 10 ms per second", () => {
    const target = new FramesSyncTarget();
    target.videoSample(40, 0);
    expect(target.update(0)).toBe(40);
    target.setAudioDelay(90);
    // Within the first 2 s the first audio delay is taken at once.
    expect(target.update(500)).toBe(90);
    target.videoSample(40, 2500);
    target.setAudioDelay(190);
    // Settled: 2.5 s since the last update at 10 ms/s is 25 ms.
    expect(target.update(3000)).toBeCloseTo(115, 6);
    expect(target.update(3100)).toBeCloseTo(116, 6);
  });

  it("an audio delay jump up moves the target 10 ms per second, never at once", () => {
    const target = new FramesSyncTarget();
    for (let at = 0; at <= 2000; at += 100) target.videoSample(40, at);
    target.setAudioDelay(80);
    target.update(2000);
    expect(target.update(2100)).toBe(80);
    target.setAudioDelay(200);
    let last = 80;
    for (let at = 2200; at <= 12_100; at += 100) {
      target.videoSample(40, at);
      const value = target.update(at) as number;
      expect(value - last).toBeLessThanOrEqual(1 + 1e-9);
      last = value;
    }
    expect(last).toBeCloseTo(180, 6);
  });

  it("an audio delay jump down slews down the same way", () => {
    const target = new FramesSyncTarget();
    for (let at = 0; at <= 2000; at += 100) target.videoSample(40, at);
    target.setAudioDelay(150);
    target.update(2100);
    target.setAudioDelay(60);
    target.videoSample(40, 3100);
    expect(target.update(3100)).toBeCloseTo(140, 6);
  });

  it("ignores an audio delay that is not a number", () => {
    const target = new FramesSyncTarget();
    target.setAudioDelay(Number.NaN);
    expect(target.audioDelay).toBeNull();
    target.setAudioDelay(-5);
    expect(target.audioDelay).toBeNull();
  });
});

/**
 * A timeline in 1 ms steps: frames captured every 33 ms (on this clock) are
 * decoded after `delay(index)` ms, and the sync is released every ms, as the
 * worker's timer would. Returns when each frame was shown.
 */
function simulate(options: {
  frames: number;
  delay: (index: number) => number;
  audio: (at: number) => number | null;
  offset?: (at: number) => number;
  /** Capture time on the sender's clock for frame `index` captured at local `capture`. */
  senderCapture?: (capture: number) => number;
}) {
  const shown: { frame: Frame; at: number; capture: number }[] = [];
  const captureOf = new Map<Frame, number>();
  let now = 0;
  const sync = new FramesSync<Frame>({
    show: (frame) => shown.push({ frame, at: now, capture: captureOf.get(frame)! }),
  });
  const decodes = new Map<number, Frame[]>();
  let end = 0;
  for (let index = 0; index < options.frames; index += 1) {
    const capture = index * 33;
    const frame = new Frame((options.senderCapture ?? ((at) => at + SKEW))(capture));
    captureOf.set(frame, capture);
    const at = capture + Math.round(options.delay(index));
    decodes.set(at, [...(decodes.get(at) ?? []), frame]);
    end = Math.max(end, at);
  }
  for (now = 0; now <= end + 400; now += 1) {
    sync.setOffset(options.offset ? options.offset(now) : SKEW);
    sync.setAudioDelay(options.audio(now));
    for (const frame of decodes.get(now) ?? []) sync.push(frame, now);
    sync.release(now);
  }
  return { sync, shown, end: now };
}

/** Video delay minus audio delay of each shown frame, from the true capture times. */
function lipSyncOf(shown: { at: number; capture: number }[], audio: number): number[] {
  return shown.map((entry) => entry.at - entry.capture - audio);
}

describe("FramesSync", () => {
  it("shows frames at once while the clock offset is unknown", () => {
    const shown: Frame[] = [];
    const sync = new FramesSync<Frame>({ show: (frame) => shown.push(frame) });
    sync.setAudioDelay(100);
    const frame = new Frame(123);
    sync.push(frame, 0);
    expect(shown).toEqual([frame]);
    expect(sync.nextDue(0)).toBeNull();
  });

  it("holds an early frame until capture + target, on this clock", () => {
    const { decode, run, shown, sync } = setup(100);
    // Video arrives in 30 ms; audio plays 100 ms after capture.
    const first = decode(0, 30);
    expect(shown).toHaveLength(0);
    expect(sync.nextDue(30)).toBe(100);
    run(99);
    expect(shown).toHaveLength(0);
    run(100);
    expect(shown).toEqual([{ frame: first, at: 100 }]);
  });

  it("shows a frame that is already late at once", () => {
    const { decode, shown, sync, run } = setup(60);
    for (let index = 0; index < 60; index += 1) {
      decode(index * 33, 20);
      run(index * 33 + 33);
    }
    // A frame stuck in the network for 250 ms: later than the target (60).
    const late = decode(60 * 33, 250);
    expect(shown.at(-1)?.frame).toBe(late);
    expect(sync.report(60 * 33 + 250).late).toBe(1);
  });

  it("never holds a frame more than 300 ms after it was decoded", () => {
    const { decode, run, shown } = setup(2000);
    decode(0, 10);
    run(309);
    expect(shown).toHaveLength(0);
    run(310);
    expect(shown).toHaveLength(1);
    expect(shown[0]!.at).toBe(310);
  });

  it("shows only the newest of several frames due at once, and closes the others", () => {
    const { shown, sync, setNow } = setup(100);
    const frames = [0, 33, 66].map((capture) => new Frame(capture + SKEW));
    setNow(70);
    for (const frame of frames) sync.push(frame, 70);
    expect(shown).toHaveLength(0);
    // The timer fired late: all three are due.
    setNow(200);
    sync.release(200);
    expect(shown.map((entry) => entry.frame)).toEqual([frames[2]]);
    expect(frames[0]!.closed).toBe(1);
    expect(frames[1]!.closed).toBe(1);
    expect(frames[2]!.closed).toBe(0);
    expect(sync.report(200).skipped).toBe(2);
  });

  it("puts video in step with audio: lip sync 0 at steady state, with jittery video", () => {
    const { shown, sync, end } = simulate({
      frames: 300,
      // Video jitters between 20 and 60 ms.
      delay: (index) => 20 + ((index * 17) % 41),
      audio: () => 90,
    });
    const steady = lipSyncOf(shown.slice(100), 90);
    expect(Math.max(...steady.map(Math.abs))).toBeLessThanOrEqual(1);
    const report = sync.report(end);
    expect(report.target).toBe(90);
    expect(Math.abs(report.lipSync as number)).toBeLessThanOrEqual(1);
    expect(report.skipped).toBe(0);
  });

  it("when video is the slower one, the target follows video", () => {
    const { shown, sync, end } = simulate({
      frames: 300,
      delay: (index) => 70 + (index % 10),
      audio: () => 30,
    });
    const report = sync.report(end);
    expect(report.video).toBe(79);
    expect(report.target as number).toBeGreaterThanOrEqual(78);
    expect(report.target as number).toBeLessThanOrEqual(79);
    // Smooth: frames are shown at an even delay, not as they arrive.
    const delays = shown.slice(100).map((entry) => entry.at - entry.capture);
    expect(Math.max(...delays) - Math.min(...delays)).toBeLessThanOrEqual(2);
    // Video is later than audio here; the page holds audio back with jitterBufferTarget.
    expect(report.lipSync as number).toBeGreaterThan(40);
  });

  it("follows a drifting sender clock through the offset the page sends", () => {
    // The sender clock gains 1 ms every second, far worse than real clocks.
    const { shown } = simulate({
      frames: 600,
      delay: () => 30,
      audio: () => 80,
      senderCapture: (capture) => capture + SKEW + capture / 1000,
      offset: (at) => SKEW + at / 1000,
    });
    const errors = lipSyncOf(shown.slice(100), 80);
    expect(Math.max(...errors.map(Math.abs))).toBeLessThanOrEqual(1);
  });

  it("a clock offset that is 40 ms off shows video 40 ms early: the offset matters", () => {
    const { shown } = simulate({
      frames: 200,
      delay: () => 30,
      audio: () => 80,
      // The page believes the sender is 40 ms further ahead than it is.
      offset: () => SKEW + 40,
    });
    const errors = lipSyncOf(shown.slice(100), 80);
    for (const error of errors) expect(error).toBeCloseTo(-40, 0);
  });

  it("an audio jump keeps every frame within 300 ms and slews the target", () => {
    const { shown, sync, end } = simulate({
      frames: 150,
      delay: () => 30,
      // The audio jitter buffer grows by 400 ms at once at 3 s (a network hiccup).
      audio: (at) => (at < 3000 ? 80 : 480),
    });
    expect(shown).toHaveLength(150);
    for (const entry of shown) {
      expect(entry.at - entry.capture).toBeLessThanOrEqual(30 + 300);
    }
    const report = sync.report(end);
    // About 2.3 s at 10 ms/s after the jump.
    expect(report.target as number).toBeGreaterThan(100);
    expect(report.target as number).toBeLessThan(110);
    // Consecutive frames never move by more than the slew allows.
    for (let index = 1; index < shown.length; index += 1) {
      const step = shown[index]!.at - shown[index]!.capture;
      const previous = shown[index - 1]!.at - shown[index - 1]!.capture;
      expect(Math.abs(step - previous)).toBeLessThanOrEqual(1);
    }
  });

  it("an audio delay that goes missing (stats reset) leaves the target on video", () => {
    const { sync, end } = simulate({
      frames: 300,
      delay: () => 30,
      audio: (at) => (at < 2000 ? 90 : null),
    });
    // From 90 down toward the video delay at 10 ms/s, over about 8 s.
    const target = sync.report(end).target as number;
    expect(target).toBeLessThan(90);
    expect(target).toBeGreaterThanOrEqual(30);
  });

  it("closes held frames on close, and frames pushed after it", () => {
    const { decode, sync } = setup(500);
    const held = decode(0, 10);
    sync.close();
    expect(held.closed).toBe(1);
    const after = new Frame(10);
    sync.push(after, 20);
    expect(after.closed).toBe(1);
  });

  it("keeps at most 30 held frames", () => {
    const { sync, setNow } = setup(10_000);
    const frames: Frame[] = [];
    for (let index = 0; index < 35; index += 1) {
      const frame = new Frame(index + SKEW);
      frames.push(frame);
      setNow(index + 1);
      sync.push(frame, 1);
    }
    expect(sync.report(1).held).toBe(30);
    expect(frames.slice(0, 5).every((frame) => frame.closed === 1)).toBe(true);
  });
});
