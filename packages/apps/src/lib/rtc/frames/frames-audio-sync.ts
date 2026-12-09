import { framesEngine } from "@/lib/rtc/frames/frames-codec-choice";
import { FRAMES_SYNC_TUNING, type FramesSyncBrowser } from "@/lib/rtc/frames/frames-tuning";

/**
 * The audio half of lip sync (#2636, spec "Lip sync"), on the page. Audio stays
 * a normal WebRTC track; this measures how late it plays, so the codec worker
 * can show video as late, and holds audio back when video is the slower one.
 *
 * Audio delay = jitter buffer delay (from the audio receiver's stats, over the
 * last poll) + one way on the network (half the round trip) + one Opus packet
 * + extra: the per-browser correction for what the stats leave out (Safari
 * about 60 ms, #2567) plus `AudioContext.outputLatency` where it reports more
 * than 0. The correction is added even where `outputLatency` is reported:
 * Safari reports 16 ms there, while the delay its stats miss lies before the
 * sound card.
 */

/** Which per-browser correction applies. Read once, from the user agent. */
export function framesSyncBrowser(
  userAgent: string,
  brands: readonly { brand: string }[] = [],
): FramesSyncBrowser {
  const engine = framesEngine(userAgent, brands);
  if (engine === "webkit") return "safari";
  if (engine === "gecko") return "firefox";
  if (engine === "chromium") return /\bAndroid\b/.test(userAgent) ? "chrome-android" : "chrome";
  return "other";
}

/** Extra audio delay in ms: the browser's correction plus `outputLatency` (seconds) where above 0. */
export function framesAudioExtraMs(
  browser: FramesSyncBrowser,
  outputLatency: number | null | undefined,
  tuning: typeof FRAMES_SYNC_TUNING = FRAMES_SYNC_TUNING,
): number {
  const output =
    typeof outputLatency === "number" && Number.isFinite(outputLatency) && outputLatency > 0
      ? outputLatency * 1000
      : 0;
  return tuning.audioCorrectionMs[browser] + output;
}

/** The counters of an `inbound-rtp` audio stats entry this module reads. */
export type FramesAudioInbound = {
  /** Seconds, summed over emitted samples. */
  jitterBufferDelay: number;
  jitterBufferEmittedCount: number;
};

/** The audio `inbound-rtp` entry and the selected pair's round trip (ms) from one report. */
export function framesAudioStats(report: RTCStatsReport): {
  inbound: FramesAudioInbound | null;
  rttMs: number | null;
} {
  let inbound: FramesAudioInbound | null = null;
  let rttMs: number | null = null;
  report.forEach((entry: Record<string, unknown>) => {
    if (entry.type === "inbound-rtp" && entry.kind === "audio") {
      const delay = entry.jitterBufferDelay;
      const count = entry.jitterBufferEmittedCount;
      if (typeof delay === "number" && typeof count === "number") {
        inbound = { jitterBufferDelay: delay, jitterBufferEmittedCount: count };
      }
    }
    if (
      entry.type === "candidate-pair" &&
      (entry.nominated === true || entry.selected === true) &&
      typeof entry.currentRoundTripTime === "number"
    ) {
      rttMs = entry.currentRoundTripTime * 1000;
    }
  });
  return { inbound, rttMs };
}

/**
 * Audio delay of one sender's audio track from successive stats. The jitter
 * buffer delay is the mean over what was emitted since the last sample, so it
 * follows changes within one poll. A counter that went backwards (a new
 * receiver, a renegotiation) starts over without a value.
 */
export class FramesAudioDelay {
  private readonly tuning: typeof FRAMES_SYNC_TUNING;
  private last: FramesAudioInbound | null = null;
  private jitterMs: number | null = null;

  constructor(tuning: typeof FRAMES_SYNC_TUNING = FRAMES_SYNC_TUNING) {
    this.tuning = tuning;
  }

  /** The jitter buffer part alone, ms; null until two samples. */
  get jitterBufferMs(): number | null {
    return this.jitterMs;
  }

  /**
   * One stats sample. Returns the audio delay in ms, or null while unknown.
   * `rttMs` is the round trip to the sender; `extraMs` from
   * `framesAudioExtraMs`.
   */
  sample(inbound: FramesAudioInbound | null, rttMs: number | null, extraMs: number) {
    if (!inbound) return this.delay(rttMs, extraMs);
    const last = this.last;
    this.last = { ...inbound };
    if (last) {
      const emitted = inbound.jitterBufferEmittedCount - last.jitterBufferEmittedCount;
      const delay = inbound.jitterBufferDelay - last.jitterBufferDelay;
      if (emitted < 0 || delay < 0) {
        // Counters went back: a new receiver. Wait for the next sample.
        this.jitterMs = null;
      } else if (emitted > 0) {
        this.jitterMs = (delay / emitted) * 1000;
      }
    }
    return this.delay(rttMs, extraMs);
  }

  private delay(rttMs: number | null, extraMs: number): number | null {
    if (this.jitterMs === null) return null;
    const oneWay = rttMs !== null && Number.isFinite(rttMs) && rttMs > 0 ? rttMs / 2 : 0;
    return this.jitterMs + oneWay + this.tuning.audioPacketMs + extraMs;
  }
}

/**
 * The audio receiver's `jitterBufferTarget` (ms) when video is the slower
 * one, or null to leave it to the browser.
 *
 * `video` is the video delay (the p90 the target uses), `audio` the audio
 * delay, `jitterBufferMs` what the jitter buffer holds now (a raise included),
 * `current` what was set last and `natural` what the buffer held on its own
 * just before that first raise. Audio is held back by the difference, so
 * audio and video meet at the video delay. Below `audioHoldMinMs` of
 * difference nothing is raised; a raise is let go once the buffer would hold
 * less than `audioHoldMinMs` above what it holds on its own.
 */
export function framesAudioHoldMs(
  input: {
    video: number | null;
    audio: number | null;
    jitterBufferMs: number | null;
    current: number | null;
    natural?: number | null;
  },
  tuning: typeof FRAMES_SYNC_TUNING = FRAMES_SYNC_TUNING,
): number | null {
  const { video, audio, jitterBufferMs, current } = input;
  if (video === null || audio === null || jitterBufferMs === null) return current;
  const gap = video - audio;
  if (current === null) {
    return gap < tuning.audioHoldMinMs
      ? null
      : Math.round(Math.min(tuning.audioHoldMaxMs, jitterBufferMs + gap));
  }
  const want = jitterBufferMs + gap;
  const natural = input.natural ?? 0;
  if (want < natural + tuning.audioHoldMinMs) return null;
  return Math.round(Math.min(tuning.audioHoldMaxMs, Math.max(0, want)));
}

/** The part of `RTCRtpReceiver` the audio sync uses; a test passes a fake. */
export type FramesAudioReceiver = {
  getStats(): Promise<RTCStatsReport>;
  jitterBufferTarget?: number | null;
};

/**
 * Polls one sender's audio receiver and holds its audio back where needed.
 * The owner calls `poll` about once a second and sends `delay` to the codec
 * worker with `FramesVideoIn.setSync`.
 */
export class FramesAudioSync {
  private readonly receiver: FramesAudioReceiver;
  private readonly measure: FramesAudioDelay;
  private readonly extraMs: () => number;
  private hold: number | null = null;
  /** The jitter buffer on its own, just before the first raise. */
  private natural: number | null = null;
  private audio: number | null = null;

  constructor(options: {
    receiver: FramesAudioReceiver;
    extraMs: () => number;
    tuning?: typeof FRAMES_SYNC_TUNING;
  }) {
    this.receiver = options.receiver;
    this.extraMs = options.extraMs;
    this.measure = new FramesAudioDelay(options.tuning);
  }

  /** The last audio delay, ms; null while unknown. */
  get delay(): number | null {
    return this.audio;
  }

  /** The `jitterBufferTarget` set, ms; null when left to the browser. */
  get heldMs(): number | null {
    return this.hold;
  }

  /**
   * Read stats once. `rttMs` is the round trip to the sender when the caller
   * knows it better (the frames clock); else the stats' candidate pair counts.
   */
  async poll(rttMs: number | null = null): Promise<number | null> {
    let report: RTCStatsReport;
    try {
      report = await this.receiver.getStats();
    } catch {
      return this.audio;
    }
    const stats = framesAudioStats(report);
    this.audio = this.measure.sample(stats.inbound, rttMs ?? stats.rttMs, this.extraMs());
    return this.audio;
  }

  /** Hold audio back when `videoMs` (the worker's video delay) is above the audio delay. */
  holdFor(videoMs: number | null): void {
    if (!("jitterBufferTarget" in this.receiver)) return;
    const next = framesAudioHoldMs({
      video: videoMs,
      audio: this.audio,
      jitterBufferMs: this.measure.jitterBufferMs,
      current: this.hold,
      natural: this.natural,
    });
    if (next === this.hold) return;
    try {
      this.receiver.jitterBufferTarget = next;
      if (this.hold === null) this.natural = this.measure.jitterBufferMs;
      this.hold = next;
      if (next === null) this.natural = null;
    } catch {
      // Out of range for this browser: leave the buffer alone.
    }
  }
}
