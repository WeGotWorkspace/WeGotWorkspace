import {
  FramesCodecChoice,
  framesEngine,
  sameFramesChoice,
  type FramesGateState,
  type FramesSendChoice,
  type FramesSendStep,
} from "@/lib/rtc/frames/frames-codec-choice";
import { framesCostMemory } from "@/lib/rtc/frames/frames-codec-probe";
import type { FramesEncodedFrame } from "@/lib/rtc/frames/frames-encoder";
import {
  framesCameraTuning,
  type FramesCodecTuning,
  type FramesEngine,
} from "@/lib/rtc/frames/frames-tuning";
import type { FramesCodecId } from "@/lib/rtc/frames/frames-wire";

/**
 * The codec choice wired to one sent stream's encoder (#2637, spec "Codec
 * choice"). `FramesCodecChoice` decides; this applies what it decides:
 *
 * - The encoder opens on `startStep()`: the best step for the receivers known
 *   so far and the remembered encode cost.
 * - A change between frame steps switches the running encoder in place
 *   (`switchTo`, the encoder's `setStep`): the next frame is a keyframe with
 *   the config-change flag. Each frame carries its codec and coded size, so
 *   the link announces the new stream on `vctl` before that keyframe and
 *   receivers reconfigure their decoder on it.
 * - Leaving frames (even VP8 at 640×360 is too slow) or coming back calls
 *   `reopen`; so does a switch the encoder could not make.
 * - Encode times feed the gate only once the encoder runs the current step:
 *   frames encoded before a switch still come out after it.
 * - While a lower relay rung runs the encoder below the step's size
 *   (`setScaled`), encode times do not feed the gate (#2959).
 * - The gate counts both rungs (#2638): while the small rung runs, each
 *   sample is the main rung's encode time plus the small rung's for the same
 *   camera frame (`FramesRungCost`).
 *
 * The owner (the relay carrier, #2634) calls `setReceivers` with the
 * `frames-cap.dec` of every receiver of this sender's frames (direct viewers,
 * relays and each relay's children), `onFrame` per encoded frame of either
 * rung, `setSmall` when the small rung opens or closes, and `tick` about once
 * per second.
 */

/** The part of `FramesCodecChoice` the sender drives; tests may fake it. */
export type FramesCodecChoiceLike = Pick<
  FramesCodecChoice,
  "current" | "setReceivers" | "recordEncode" | "tick"
> &
  Partial<Pick<FramesCodecChoice, "costP90Ms" | "gate" | "setSourceFrameRate">>;

export type FramesCodecSenderOptions = {
  choice: FramesCodecChoiceLike;
  /** Switch the running encoder; resolves false when it could not. */
  switchTo(step: FramesSendStep): Promise<boolean>;
  /** Open the encoder on `step`, or stop it and use the RTP path when null. */
  reopen(step: FramesSendStep | null): void;
};

function stepOf(choice: FramesSendChoice): FramesSendStep | null {
  return choice.carrier === "frames"
    ? { codec: choice.codec, width: choice.width, height: choice.height }
    : null;
}

/** Pending samples kept while the other rung's half of a camera frame is still out. */
const MAX_COST_PENDING = 8;

/**
 * Sums the encode time of both rungs per camera frame (matched by capture
 * time). The two outputs come back in either order; a main sample whose small
 * half never comes (the small rung dropped that frame) counts alone once
 * newer frames pushed it out.
 */
export class FramesRungCost {
  private small = false;
  private readonly main = new Map<number, number>();
  private readonly smallMs = new Map<number, number>();

  setSmall(on: boolean): void {
    this.small = on;
    this.main.clear();
    this.smallMs.clear();
  }

  /**
   * One encoded frame's time; returns the samples complete now (ms per
   * captured frame). Every rung but the small one is a stream's main rung:
   * the camera's 0, or a share's 2 (#2639), which has no small rung.
   */
  add(rung: number, capture: number, ms: number): number[] {
    if (rung !== 0 && rung !== 1 && rung !== 2) return [];
    const isMain = rung !== 1;
    if (!this.small) return isMain ? [ms] : [];
    const own = isMain ? this.main : this.smallMs;
    const other = isMain ? this.smallMs : this.main;
    const half = other.get(capture);
    if (half !== undefined) {
      other.delete(capture);
      return [ms + half];
    }
    own.set(capture, ms);
    const out: number[] = [];
    while (own.size > MAX_COST_PENDING) {
      const [oldest, oldestMs] = own.entries().next().value as [number, number];
      own.delete(oldest);
      // A main frame alone still costs what it cost; a lone small half is dropped.
      if (isMain) out.push(oldestMs);
    }
    return out;
  }
}

export class FramesCodecSender {
  private readonly options: FramesCodecSenderOptions;
  private readonly cost = new FramesRungCost();
  private small = false;
  private applied: FramesSendChoice;
  /** Encode times count only after the encoder's first config-change keyframe on the step. */
  private measuring = true;
  /** The encoder runs below the step's size (a lower relay rung): its times say nothing of the step. */
  private scaled = false;
  /** Bumped per switch, so a late answer of an older switch is ignored. */
  private switches = 0;
  private closed = false;

  constructor(options: FramesCodecSenderOptions) {
    this.options = options;
    this.applied = options.choice.current();
  }

  /** What the sender sends now. */
  current(): FramesSendChoice {
    return this.applied;
  }

  /** The gate's last p90 encode time per frame, ms; null until it measured one. */
  costP90Ms(): number | null {
    return this.options.choice.costP90Ms?.() ?? null;
  }

  /** The cost gate's floor and remembered costs; null when the choice does not tell. */
  gate(): FramesGateState | null {
    return this.options.choice.gate?.() ?? null;
  }

  /** The step to open the encoder on; null when the sender uses the RTP path. */
  startStep(): FramesSendStep | null {
    return stepOf(this.applied);
  }

  /**
   * Stop the sender. The owner calls this before it stops the stream or the
   * encoder: the `false` answers of switches still open then do not reopen it.
   */
  close(): void {
    this.closed = true;
    this.switches += 1;
  }

  /** The `frames-cap.dec` of every receiver of this sender's frames. */
  setReceivers(receivers: readonly (readonly FramesCodecId[])[]): void {
    if (this.closed) return;
    this.apply(this.options.choice.setReceivers(receivers));
  }

  /** The camera's own frame rate (#2961): the gate allows a share of its frame interval. */
  setSourceFrameRate(fps: number | undefined): void {
    if (this.closed || !this.options.choice.setSourceFrameRate) return;
    this.apply(this.options.choice.setSourceFrameRate(fps));
  }

  /** The small rung opened or closed: the gate counts it from now on, or no longer. */
  setSmall(on: boolean): void {
    this.small = on;
    this.cost.setSmall(on);
  }

  /**
   * The encoder runs below the step's size, or no longer (a lower relay rung,
   * #2936). Its encode times then say nothing about the step, so the gate does
   * not hear them: a weak phone on the 320×180 relay rung would otherwise
   * remember a cost it never paid under the step's name, or a main-size spike
   * under a step it runs small (#2959). Back on the step's size, the times
   * count again from the encoder's next config-change keyframe.
   */
  setScaled(on: boolean): void {
    if (on === this.scaled) return;
    this.scaled = on;
    if (!on) this.measuring = false;
  }

  /** One frame out of this sender's encoder, of either rung. */
  onFrame(frame: FramesEncodedFrame): void {
    if (this.closed || this.scaled) return;
    const step = stepOf(this.applied);
    if (!step) return;
    // The sample counts under the step's nominal size; the encoder fits the camera into it.
    if (!this.measuring) {
      if (!(frame.rung !== 1 && frame.key && frame.configChange && frame.codec === step.codec)) {
        return;
      }
      this.measuring = true;
      // Halves from before the switch would pair with frames after it.
      this.cost.setSmall(this.small);
    }
    if (frame.codec !== step.codec || frame.encodeMs === null) return;
    for (const ms of this.cost.add(frame.rung, frame.capture, frame.encodeMs)) {
      if (this.closed || !sameFramesChoice(this.applied, { carrier: "frames", ...step })) return;
      this.apply(this.options.choice.recordEncode({ ...step, ms }));
    }
  }

  tick(): void {
    if (this.closed) return;
    this.apply(this.options.choice.tick());
  }

  private apply(next: FramesSendChoice): void {
    const previous = this.applied;
    if (sameFramesChoice(previous, next)) return;
    this.applied = next;
    const step = stepOf(next);
    const switchId = ++this.switches;
    if (!step || previous.carrier === "rtp") {
      // Leaving or coming back to frames: the owner closes or opens the encoder.
      this.measuring = true;
      this.options.reopen(step);
      return;
    }
    this.measuring = false;
    void this.options.switchTo(step).then(
      (ok) => this.switched(switchId, ok),
      () => this.switched(switchId, false),
    );
  }

  private switched(switchId: number, ok: boolean): void {
    if (this.closed || ok || switchId !== this.switches) return;
    // The encoder kept its old config: open a fresh one on the current step.
    this.measuring = true;
    this.options.reopen(stepOf(this.applied));
  }
}

/** The engine this browser runs on, for `FRAMES_CODEC_TUNING.encodesWell`. */
export function browserFramesEngine(): FramesEngine {
  const nav = globalThis.navigator as
    (Navigator & { userAgentData?: { brands?: readonly { brand: string }[] } }) | undefined;
  return framesEngine(nav?.userAgent ?? "", nav?.userAgentData?.brands ?? []);
}

/**
 * The browser's sender for one call: engine from the user agent, encode cost
 * remembered in `localStorage`. `encodable` comes from `probeFramesEncodable`.
 */
export function createFramesCodecSender(
  options: Omit<FramesCodecSenderOptions, "choice"> & {
    encodable: readonly FramesCodecId[];
    /** Another stream's sizes and frame rate (a share, #2639); the camera's by default. */
    tuning?: FramesCodecTuning;
    /** A phone (#2961): on Chromium its camera prefers VP8 (`framesCameraTuning`). */
    weakDevice?: boolean;
  },
): FramesCodecSender {
  const engine = browserFramesEngine();
  const choice = new FramesCodecChoice({
    engine,
    encodable: options.encodable,
    memory: framesCostMemory(),
    tuning: options.tuning ?? framesCameraTuning(engine, options.weakDevice ?? false),
  });
  return new FramesCodecSender({ choice, switchTo: options.switchTo, reopen: options.reopen });
}
