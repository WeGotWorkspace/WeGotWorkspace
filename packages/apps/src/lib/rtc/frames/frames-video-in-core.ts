import {
  FramesReceiver,
  type FramesDecodeInput,
  type FramesKeyAskWhy,
  type FramesReceivedFrame,
  type FramesReceiverStats,
  type FramesStreamInfo,
} from "@/lib/rtc/frames/frames-receiver";
import { FramesRungGate } from "@/lib/rtc/frames/frames-rung";
import { FRAMES_TUNING } from "@/lib/rtc/frames/frames-tuning";
import type { FramesRung } from "@/lib/rtc/frames/frames-wire";

/**
 * Which frames of one sender go to its decoder (#2633, rungs #2638): one
 * `FramesReceiver` per rung stream, and a `FramesRungGate` that hands the
 * decoder the shown rung until a keyframe of the wanted one arrives.
 *
 * It holds no decoder, track or renderer: `FramesVideoIn` runs it on the page
 * next to its decode slot, and the codec worker runs it next to the decoder
 * itself when the frame channels live there (#2807).
 */

export type FramesVideoInCoreOptions = {
  /** The first stream's index on its link. */
  idx: number;
  /** The first stream's rung; main by default. */
  rung?: FramesRung;
  /** Send one text message on the link's `vctl` channel. */
  sendControl: (text: string) => void;
  now: () => number;
  onKeyAsk?: (why: FramesKeyAskWhy) => void;
  /** Hand one decodable frame to the decoder, in order. */
  decode: (frame: FramesDecodeInput) => void;
};

/** What the page reads of a core it does not run itself (the codec worker's, #2807). */
export type FramesVideoInCoreView = {
  /** Frames handed to the decoder. */
  handed: number;
  /** The sender's frames the handed ones span, from their seq steps (#2727). */
  spanned: number;
  /** The rung the decoder gets now; null before the first keyframe. */
  shown: FramesRung | null;
  /** Each rung with a stream, and its index on the link. */
  rungs: [FramesRung, number][];
  /** Each rung's receiver counters. */
  rx: Record<string, FramesReceiverStats>;
};

/**
 * The sender's frames one handed frame stands for: its seq step on the same
 * rung, 1 after a rung switch or a new stream, at most one second of frames.
 */
function seqStep(
  last: { rung: FramesRung; seq: number } | null,
  rung: FramesRung,
  seq: number,
): number {
  if (!last || last.rung !== rung || seq <= last.seq) return 1;
  return Math.min(seq - last.seq, FRAMES_TUNING.framerate);
}

/** Frames held after a keyframe of another rung (about 2 s of video); more drops the hold. */
const PENDING_FRAMES_MAX = 60;

export class FramesVideoInCore {
  private readonly options: FramesVideoInCoreOptions;
  private closed = false;
  /** Made once, for stats after every stream ended. */
  private closedStandIn: FramesReceiver | null = null;
  /** One receiver per rung stream, while its stream is announced. */
  private readonly receivers = new Map<FramesRung, FramesReceiver>();
  private readonly gate = new FramesRungGate();
  /** Frames handed to the decoder, over every rung. */
  private handedCount = 0;
  /** The sender's frames the handed ones span, from their seq steps (#2727). */
  private spannedCount = 0;
  /** Rung and seq of the frame handed last. */
  private lastHanded: { rung: FramesRung; seq: number } | null = null;
  /**
   * A keyframe of another rung the gate held back because the shown rung is not
   * idle yet, and the frames after it. The encoder sends no second keyframe
   * unprompted, so `tick` hands them over once the shown rung stayed quiet.
   */
  private pending: { rung: FramesRung; frames: FramesDecodeInput[] } | null = null;

  constructor(options: FramesVideoInCoreOptions) {
    this.options = options;
    this.addReceiver(options.rung ?? 0, options.idx);
  }

  /** The receiver of the rung the decoder gets now (else of the first stream), for stats. */
  get receiver(): FramesReceiver {
    const active = this.gate.active;
    const shown = active === null ? undefined : this.receivers.get(active);
    return (
      shown ??
      this.receivers.values().next().value ??
      (this.closedStandIn ??= this.closedReceiver())
    );
  }

  idxOf(rung: FramesRung): number | null {
    return this.receivers.get(rung)?.idx ?? null;
  }

  get rungStats(): Record<string, FramesReceiverStats> {
    return Object.fromEntries(
      [...this.receivers].map(([rung, receiver]) => [String(rung), { ...receiver.stats }]),
    );
  }

  rungs(): FramesRung[] {
    return [...this.receivers.keys()];
  }

  get handed(): number {
    return this.handedCount;
  }

  get spanned(): number {
    return this.spannedCount;
  }

  get shownRung(): FramesRung | null {
    return this.gate.active;
  }

  /** Everything the page reads, in one plain object. */
  view(): FramesVideoInCoreView {
    return {
      handed: this.handedCount,
      spanned: this.spannedCount,
      shown: this.gate.active,
      rungs: [...this.receivers].map(([rung, receiver]) => [rung, receiver.idx]),
      rx: this.rungStats,
    };
  }

  /**
   * A stream of this sender was announced: rung main by default. Another
   * index for a rung starts that rung's receiver over.
   */
  announce(info: FramesStreamInfo, rung: FramesRung = 0, idx?: number): void {
    if (this.closed) return;
    let receiver = this.receivers.get(rung);
    if (idx !== undefined && receiver && receiver.idx !== idx) {
      receiver.close();
      receiver = undefined;
    }
    if (!receiver) {
      if (idx === undefined) return;
      receiver = this.addReceiver(rung, idx);
    }
    receiver.announce(info, this.options.now());
  }

  push(frame: FramesReceivedFrame, rung: FramesRung = 0): void {
    this.receivers.get(rung)?.push(frame, this.options.now());
  }

  want(rung: FramesRung): void {
    this.gate.want(rung);
  }

  dropRung(rung: FramesRung): void {
    const receiver = this.receivers.get(rung);
    this.receivers.delete(rung);
    receiver?.close();
    if (this.pending?.rung === rung) this.pending = null;
  }

  /** The decoder failed and starts over: every rung waits for a keyframe again. */
  decoderError(): void {
    if (this.closed) return;
    const now = this.options.now();
    for (const receiver of this.receivers.values()) receiver.decoderError(now);
  }

  tick(): void {
    const now = this.options.now();
    for (const receiver of this.receivers.values()) receiver.tick(now);
    this.releasePending(now);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    for (const receiver of this.receivers.values()) receiver.close();
    this.pending = null;
  }

  private addReceiver(rung: FramesRung, idx: number): FramesReceiver {
    const receiver = new FramesReceiver({
      idx,
      sendControl: this.options.sendControl,
      onKeyAsk: this.options.onKeyAsk,
      decode: (frame) => this.decode(rung, frame),
    });
    this.receivers.set(rung, receiver);
    return receiver;
  }

  private decode(rung: FramesRung, frame: FramesDecodeInput): void {
    if (this.pending?.rung === rung) {
      if (frame.key) this.pending.frames = [];
      this.pending.frames.push(frame);
      if (this.pending.frames.length > PENDING_FRAMES_MAX) this.pending = null;
      return;
    }
    const admit = this.gate.admit(rung, frame.key, this.options.now());
    if (admit === "drop") {
      if (frame.key) this.pending = { rung, frames: [frame] };
      return;
    }
    // The shown rung resumed: a held keyframe of another rung is not needed.
    if (this.pending && admit === "pass") this.pending = null;
    this.deliver(rung, frame, admit);
  }

  /** Hand a held keyframe (and what followed) over once the shown rung has been idle long enough. */
  private releasePending(now: number): void {
    const pending = this.pending;
    if (!pending) return;
    const admit = this.gate.admit(pending.rung, true, now);
    if (admit === "drop") return;
    this.pending = null;
    pending.frames.forEach((frame, i) =>
      this.deliver(pending.rung, frame, i === 0 ? admit : "pass"),
    );
  }

  private deliver(rung: FramesRung, frame: FramesDecodeInput, admit: "pass" | "switch"): void {
    this.handedCount += 1;
    this.spannedCount += seqStep(this.lastHanded, rung, frame.seq);
    this.lastHanded = { rung, seq: frame.seq };
    // A switch of rung configures the decoder for the new rung's size.
    this.options.decode(admit === "switch" ? { ...frame, configChange: true } : frame);
    if (admit !== "switch") return;
    // The old rung is no longer shown: its receiver stops asking for keyframes.
    // The wanted rung's receiver stays while it is still on its way.
    for (const [other, receiver] of this.receivers) {
      if (other === rung || other === this.gate.wanted) continue;
      receiver.close();
      this.receivers.delete(other);
    }
  }

  /** A stand-in for stats after every stream ended. */
  private closedReceiver(): FramesReceiver {
    const receiver = new FramesReceiver({
      idx: -1,
      sendControl: () => {},
      decode: () => {},
    });
    receiver.close();
    return receiver;
  }
}
