import {
  FRAMES_CODEC_TUNING,
  type FramesCodecTuning,
  type FramesEngine,
} from "@/lib/rtc/frames/frames-tuning";
import type { FramesCodecId } from "@/lib/rtc/frames/frames-wire";

/**
 * Which codec and size a frames sender encodes (#2637, spec
 * `.agents/specs/2630-meet-video-frames/spec.md`, "Codec choice").
 *
 * - **The pick.** Walk `FRAMES_CODEC_TUNING.order` (VP9, then VP8) and take
 *   the first codec that every receiver of the sender's frames decodes
 *   (direct viewers, relays and each relay's children, since relays copy
 *   bytes), that this encoder can send (VP9 only with `L1T3`), and that this
 *   engine encodes well (VP9: Chromium and WebKit). VP8 is the fallback:
 *   every client decodes it, whatever its `dec` says.
 * - **Joiners.** A receiver without a codec moves the sender off it at once.
 *   The sender moves back only after that receiver has been gone for 30 s.
 * - **Encode-cost gate.** The signal is the encoder's own time per frame:
 *   from `encode()` to its output, in ms, summed over every rung the sender
 *   encodes for that capture frame. When the p90 over the last 3 s is above
 *   40% of the frame interval (13.3 ms at 30 fps), and the current step has
 *   run for 3 s with at least 30 samples, the sender steps down the ladder:
 *   VP9 960×540 → VP8 960×540 → VP8 640×360 → the RTP path.
 * - **Stepping up.** The measured p90 per codec and size is remembered on
 *   this device (`FramesCostMemory`). The sender steps up only to a step
 *   whose remembered cost fits (or was never measured), at most once per
 *   60 s. A new call starts at the best step whose remembered cost fits.
 *   When none fits, it starts on the lowest step once more (#2835): the
 *   RTP path measures nothing, so without that, one overloaded call would
 *   keep the device off frames for as long as the cost is remembered. The
 *   gate's window then decides, and the memory is refreshed either way.
 *
 * A change returns a new choice. The encoder applies it at the next keyframe
 * with the config-change flag, after announcing the stream on `vctl`.
 */

export type FramesSendStep = { codec: FramesCodecId; width: number; height: number };

export type FramesSendChoice = ({ carrier: "frames" } & FramesSendStep) | { carrier: "rtp" };

type CodecTuning = FramesCodecTuning;

/** What the pick needs to know about a sender and its receivers. */
export type FramesCodecContext = {
  engine: FramesEngine;
  /** Codecs this sender's encoder can send (see `probeFramesEncodable`). */
  encodable: readonly FramesCodecId[];
  /** `frames-cap.dec` of every receiver of this sender's frames. */
  receivers: readonly (readonly FramesCodecId[])[];
  /** Codecs held off: a receiver without them is here or left less than 30 s ago. */
  held?: readonly FramesCodecId[];
};

/** The cost gate for debug stats: floor (the ladder length means RTP) and remembered cost per step. */
export type FramesGateState = {
  floor: number;
  /** Per ladder step, best first: codec id, width, height, remembered p90 ms or null. */
  steps: [FramesCodecId, number, number, number | null][];
};

/** Remembered encode cost (p90 ms per frame) per codec and size on this device. */
export type FramesCostMemory = {
  /** Null when never measured, or measured too long ago to count. */
  get(step: FramesSendStep): number | null;
  set(step: FramesSendStep, p90Ms: number): void;
};

/**
 * Engine from the user agent. Encode quality differs per engine and cannot be
 * feature-detected, so this is the one place the frames path reads it.
 */
export function framesEngine(
  userAgent: string,
  brands: readonly { brand: string }[] = [],
): FramesEngine {
  if (brands.some((entry) => entry.brand === "Chromium")) return "chromium";
  if (/\bFirefox\//.test(userAgent)) return "gecko";
  if (/\b(?:HeadlessChrome|Chrome|Chromium)\//.test(userAgent)) return "chromium";
  if (/\bAppleWebKit\//.test(userAgent)) return "webkit";
  return "other";
}

/** The codec every client decodes: the last entry of the order. */
function fallbackCodec(tuning: CodecTuning): FramesCodecId {
  return tuning.order[tuning.order.length - 1]!;
}

/** Whether `codec` may be sent in this context, ignoring encode cost. */
export function framesCodecAllowed(
  codec: FramesCodecId,
  context: FramesCodecContext,
  tuning: CodecTuning = FRAMES_CODEC_TUNING,
): boolean {
  if (!context.encodable.includes(codec)) return false;
  const engines = tuning.encodesWell[codec];
  if (engines && !engines.includes(context.engine)) return false;
  if (tuning.alwaysDecoded.includes(codec)) return true;
  if (context.held?.includes(codec)) return false;
  return context.receivers.every((dec) => dec.includes(codec));
}

/** The first codec of the order this context allows; null when even the fallback cannot be sent. */
export function pickFramesCodec(
  context: FramesCodecContext,
  tuning: CodecTuning = FRAMES_CODEC_TUNING,
): FramesCodecId | null {
  return tuning.order.find((codec) => framesCodecAllowed(codec, context, tuning)) ?? null;
}

/**
 * The gate's ladder, best first: every codec at the main size, then the
 * fallback codec smaller. A tuning whose reduced size is the main size (a
 * share, #2639) has no smaller step: the step is not listed twice.
 */
export function framesStepLadder(tuning: CodecTuning = FRAMES_CODEC_TUNING): FramesSendStep[] {
  const main = tuning.order.map((codec) => ({ codec, ...tuning.mainSize }));
  const reduced = { codec: fallbackCodec(tuning), ...tuning.reducedSize };
  const listed = main.some(
    (step) =>
      step.codec === reduced.codec &&
      step.width === reduced.width &&
      step.height === reduced.height,
  );
  return listed ? main : [...main, reduced];
}

/**
 * Encode time per frame, in ms, the gate allows at the p90: a share of the
 * frame interval. `sourceFps` is the camera's own frame rate when known
 * (#2961): a 20 fps camera leaves 50 ms per frame, not 33. Never above the
 * tuning's frame rate, which is what the encoder is asked for.
 */
export function framesCostLimitMs(
  tuning: CodecTuning = FRAMES_CODEC_TUNING,
  sourceFps?: number,
): number {
  const fps =
    sourceFps !== undefined && Number.isFinite(sourceFps) && sourceFps > 0
      ? Math.min(sourceFps, tuning.framerate)
      : tuning.framerate;
  return (1000 / fps) * tuning.gateShareOfInterval;
}

/** Nearest-rank percentile of unsorted values; null when empty. */
export function framesPercentile(values: readonly number[], share: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.min(sorted.length, Math.max(1, Math.ceil(share * sorted.length)));
  return sorted[rank - 1]!;
}

export function sameFramesChoice(a: FramesSendChoice, b: FramesSendChoice): boolean {
  if (a.carrier === "rtp" || b.carrier === "rtp") return a.carrier === b.carrier;
  return a.codec === b.codec && a.width === b.width && a.height === b.height;
}

/** One encode, as the encoder measured it, tagged with what it encoded. */
export type FramesEncodeSample = FramesSendStep & {
  /** From `encode()` to its output, summed over every rung of this capture frame. */
  ms: number;
};

export type FramesCodecChoiceOptions = {
  engine: FramesEngine;
  encodable: readonly FramesCodecId[];
  /**
   * Required: the gate steps up only to steps whose remembered cost fits, so
   * without memory it would retry a step that just failed every 60 s.
   * `framesCostMemory()` in `frames-codec-probe.ts` keeps it in `localStorage`.
   */
  memory: FramesCostMemory;
  /** Monotonic ms. */
  now?: () => number;
  tuning?: CodecTuning;
};

/**
 * The per-sender choice over time: receivers, holds and the encode-cost gate.
 * Call `setReceivers` when the set of receivers or their `dec` changes,
 * `recordEncode` per encoded frame, and `tick` now and then (about once per
 * second) so holds end and step-ups happen while no frames are encoded.
 */
export class FramesCodecChoice {
  private readonly engine: FramesEngine;
  private readonly encodable: readonly FramesCodecId[];
  private readonly memory: FramesCostMemory;
  private readonly now: () => number;
  private readonly tuning: CodecTuning;
  private readonly ladder: readonly FramesSendStep[];
  private limitMs: number;

  private receivers: readonly (readonly FramesCodecId[])[] = [];
  /** Per codec: held off until this time; `Infinity` while a receiver lacks it. */
  private readonly heldUntil = new Map<FramesCodecId, number>();
  /** Best ladder index the gate allows; the ladder length means the RTP path. */
  private floor: number;
  private gateChangedAt = Number.NEGATIVE_INFINITY;
  private choice: FramesSendChoice = { carrier: "rtp" };
  private stepStartedAt = 0;
  private samples: { at: number; ms: number }[] = [];
  private savedAt = Number.NEGATIVE_INFINITY;
  private p90: number | null = null;

  constructor(options: FramesCodecChoiceOptions) {
    this.engine = options.engine;
    this.encodable = options.encodable;
    this.memory = options.memory;
    this.now = options.now ?? (() => performance.now());
    this.tuning = options.tuning ?? FRAMES_CODEC_TUNING;
    this.ladder = framesStepLadder(this.tuning);
    this.limitMs = framesCostLimitMs(this.tuning);
    // No step fits: re-probe the lowest one in this call (#2835).
    this.floor = Math.min(this.firstFitting(0), this.ladder.length - 1);
    this.resolve(this.now());
  }

  current(): FramesSendChoice {
    return this.choice;
  }

  /**
   * The camera's own frame rate (#2961): the gate allows a share of its frame
   * interval. A higher limit can let a step back in that the remembered cost
   * kept out.
   */
  setSourceFrameRate(fps: number | undefined): FramesSendChoice {
    const limit = framesCostLimitMs(this.tuning, fps);
    const before = this.limitMs;
    this.limitMs = limit;
    if (limit > before) {
      this.floor = Math.min(this.floor, Math.min(this.firstFitting(0), this.ladder.length - 1));
    }
    return this.update(this.now());
  }

  /** The p90 limit in ms the gate holds encodes to now. */
  limit(): number {
    return this.limitMs;
  }

  /** p90 encode time of the current step over the last window, once it has enough samples. */
  costP90Ms(): number | null {
    return this.p90;
  }

  /** The gate's floor and the remembered cost per ladder step (debug stats). */
  gate(): FramesGateState {
    return {
      floor: this.floor,
      steps: this.ladder.map((step) => [
        step.codec,
        step.width,
        step.height,
        this.memory.get(step),
      ]),
    };
  }

  /** The `frames-cap.dec` of every receiver of this sender's frames. */
  setReceivers(receivers: readonly (readonly FramesCodecId[])[]): FramesSendChoice {
    const now = this.now();
    this.receivers = receivers.map((dec) => [...dec]);
    for (const codec of this.tuning.order) {
      if (this.tuning.alwaysDecoded.includes(codec)) continue;
      if (this.receivers.some((dec) => !dec.includes(codec))) {
        this.heldUntil.set(codec, Number.POSITIVE_INFINITY);
      } else if (this.heldUntil.get(codec) === Number.POSITIVE_INFINITY) {
        this.heldUntil.set(codec, now + this.tuning.joinerHoldMs);
      }
    }
    return this.update(now);
  }

  recordEncode(sample: FramesEncodeSample): FramesSendChoice {
    const now = this.now();
    const current = this.choice;
    if (current.carrier === "rtp" || !sameFramesChoice(current, { carrier: "frames", ...sample })) {
      return this.update(now);
    }
    if (!Number.isFinite(sample.ms) || sample.ms < 0) return this.update(now);
    this.samples.push({ at: now, ms: sample.ms });
    const since = now - this.tuning.gateWindowMs;
    while (this.samples.length > 0 && this.samples[0]!.at < since) this.samples.shift();

    const ready =
      now - this.stepStartedAt >= this.tuning.gateWindowMs &&
      this.samples.length >= this.tuning.gateMinSamples;
    this.p90 = ready
      ? framesPercentile(
          this.samples.map((entry) => entry.ms),
          this.tuning.gatePercentile,
        )
      : null;
    if (this.p90 === null) return this.update(now);

    if (this.p90 > this.limitMs) {
      this.memory.set(current, this.p90);
      this.savedAt = now;
      this.floor = this.firstFitting(this.ladderIndex(current) + 1);
      this.gateChangedAt = now;
    } else if (now - this.savedAt >= this.tuning.costSaveIntervalMs) {
      this.memory.set(current, this.p90);
      this.savedAt = now;
    }
    return this.update(now);
  }

  tick(): FramesSendChoice {
    return this.update(this.now());
  }

  private update(now: number): FramesSendChoice {
    for (const [codec, until] of this.heldUntil) {
      if (until <= now) this.heldUntil.delete(codec);
    }
    if (this.floor > 0 && now - this.gateChangedAt >= this.tuning.stepUpIntervalMs) {
      const up = this.bestFittingAbove(this.floor);
      if (up !== null) {
        this.floor = up;
        this.gateChangedAt = now;
      }
    }
    return this.resolve(now);
  }

  private resolve(now: number): FramesSendChoice {
    let next: FramesSendChoice = { carrier: "rtp" };
    for (let index = this.floor; index < this.ladder.length; index++) {
      const step = this.ladder[index]!;
      if (this.allowed(step.codec)) {
        next = { carrier: "frames", ...step };
        break;
      }
    }
    if (!sameFramesChoice(next, this.choice)) {
      this.choice = next;
      this.stepStartedAt = now;
      this.samples = [];
      this.p90 = null;
    }
    return this.choice;
  }

  private allowed(codec: FramesCodecId): boolean {
    return framesCodecAllowed(
      codec,
      {
        engine: this.engine,
        encodable: this.encodable,
        receivers: this.receivers,
        held: [...this.heldUntil.keys()],
      },
      this.tuning,
    );
  }

  private fits(step: FramesSendStep): boolean {
    const remembered = this.memory.get(step);
    return remembered === null || remembered <= this.limitMs;
  }

  /** First ladder index at or after `from` whose remembered cost fits; the ladder length if none. */
  private firstFitting(from: number): number {
    for (let index = from; index < this.ladder.length; index++) {
      if (this.fits(this.ladder[index]!)) return index;
    }
    return this.ladder.length;
  }

  /** Best ladder index above `floor` that is allowed now and whose remembered cost fits. */
  private bestFittingAbove(floor: number): number | null {
    for (let index = 0; index < floor; index++) {
      const step = this.ladder[index]!;
      if (this.allowed(step.codec) && this.fits(step)) return index;
    }
    return null;
  }

  private ladderIndex(step: FramesSendStep): number {
    return this.ladder.findIndex((entry) =>
      sameFramesChoice({ carrier: "frames", ...entry }, { carrier: "frames", ...step }),
    );
  }
}
