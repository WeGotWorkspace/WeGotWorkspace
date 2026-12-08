import {
  FramesCodecChoice,
  framesEngine,
  sameFramesChoice,
  type FramesSendChoice,
  type FramesSendStep,
} from "@/lib/rtc/frames/frames-codec-choice";
import { framesCostMemory } from "@/lib/rtc/frames/frames-codec-probe";
import type { FramesEncodedFrame } from "@/lib/rtc/frames/frames-encoder";
import type { FramesEngine } from "@/lib/rtc/frames/frames-tuning";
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
 *
 * The owner (the relay carrier, #2634) calls `setReceivers` with the
 * `frames-cap.dec` of every receiver of this sender's frames (direct viewers,
 * relays and each relay's children), `onFrame` per encoded frame, and `tick`
 * about once per second.
 */

/** The part of `FramesCodecChoice` the sender drives; tests may fake it. */
export type FramesCodecChoiceLike = Pick<
  FramesCodecChoice,
  "current" | "setReceivers" | "recordEncode" | "tick"
>;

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

export class FramesCodecSender {
  private readonly options: FramesCodecSenderOptions;
  private applied: FramesSendChoice;
  /** Encode times count only after the encoder's first config-change keyframe on the step. */
  private measuring = true;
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

  /** One frame out of this sender's encoder. */
  onFrame(frame: FramesEncodedFrame): void {
    if (this.closed) return;
    const step = stepOf(this.applied);
    if (!step) return;
    // The sample counts under the step's nominal size; the encoder fits the camera into it.
    if (!this.measuring) {
      if (!(frame.key && frame.configChange && frame.codec === step.codec)) return;
      this.measuring = true;
    }
    if (frame.codec !== step.codec || frame.encodeMs === null) return;
    this.apply(this.options.choice.recordEncode({ ...step, ms: frame.encodeMs }));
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
  options: Omit<FramesCodecSenderOptions, "choice"> & { encodable: readonly FramesCodecId[] },
): FramesCodecSender {
  const choice = new FramesCodecChoice({
    engine: browserFramesEngine(),
    encodable: options.encodable,
    memory: framesCostMemory(),
  });
  return new FramesCodecSender({ choice, switchTo: options.switchTo, reopen: options.reopen });
}
