import { FRAMES_TUNING } from "@/lib/rtc/frames/frames-tuning";
import { framePieceForStream, type FramesLayer } from "@/lib/rtc/frames/frames-wire";

/**
 * One outgoing link for one stream: the sender or a relay to one receiver
 * (#2631, spec "Per-link sender").
 *
 * - Keyframes go on `vkey` and are never dropped.
 * - Deltas go on `vdelta`. Before each one the link compares what is still
 *   queued (`bufferedAmount` of both channels) with a budget of about 120 ms
 *   of what it drained lately, between 4 KB and 24 KB. It drops T2 above half
 *   the budget, T1 above the budget and T0 only above three times the budget,
 *   so one encoded stream reaches different children at 30, 15 or 7.5 fps,
 *   and a slow child never slows the others.
 * - A delta whose `ref` never went out on this link cannot be decoded there,
 *   so it is not sent: after a dropped T1 the T2 that needs it goes too, and
 *   after a dropped T0 the link skips until the next keyframe.
 * - Late joiners: a new link sends no delta before a keyframe. It sends the
 *   stream's retained latest keyframe first; without one it asks upstream
 *   and holds deltas until a keyframe went out.
 * - Key asks go upstream at most once per 500 ms, and only once the queue
 *   has drained to a quarter of the budget.
 */

/** The part of an `RTCDataChannel` a link uses. */
export type FramesSendChannel = {
  readonly readyState: RTCDataChannelState;
  readonly bufferedAmount: number;
  send(data: ArrayBuffer): void;
};

/** One encoded frame as wire pieces; the link rewrites only the stream index. */
export type FramesOutFrame = {
  key: boolean;
  layer: FramesLayer;
  seq: number;
  ref: number;
  pieces: readonly ArrayBuffer[];
};

export type FramesKeyAskReason = "start" | "wait" | "behind" | "chain" | "child";

export type FramesLinkOutOptions = {
  /** Reliable, ordered: keyframes. */
  keyChannel: FramesSendChannel;
  /** `ordered: false, maxRetransmits: 0`: deltas. */
  deltaChannel: FramesSendChannel;
  /** This stream's index on this link. */
  stream: number;
  /** Ask upstream (the encoder or the parent relay) for a keyframe. */
  askKey: (reason: FramesKeyAskReason) => void;
  /** The stream's retained latest keyframe, which the sender and every relay keep. */
  latestKey?: () => FramesOutFrame | null;
};

export type FramesLinkOutStats = {
  frames: number;
  keys: number;
  bytes: number;
  /** Deltas dropped by pacing, per temporal layer. */
  paced: [number, number, number];
  /** Deltas not sent because their `ref` never went out here. */
  chain: number;
  /** Deltas held while the link waits for a keyframe. */
  waitKey: number;
  keyAsks: number;
  /** Drain rate in kbps, null until the queue has built up once. */
  rateKbps: number | null;
};

/**
 * What the owner of a stream reads of one link's sender: a `FramesLinkOut`,
 * or a stand-in for the one the codec worker runs (#2807).
 */
export type FramesOutView = Pick<FramesLinkOut, "waitingForKey" | "stats" | "queued" | "keyWanted">;

export class FramesLinkOut {
  private readonly options: FramesLinkOutOptions;
  private needKey = true;
  /** A keyframe went out on this link once; the retained one is only for a fresh link. */
  private primed = false;
  private keyAskedAt = Number.NEGATIVE_INFINITY;
  /** Seqs that went out on this link lately, oldest first. */
  private readonly sent: number[] = [];
  /** Bytes per ms; unknown until the queue builds. */
  private rate = Number.POSITIVE_INFINITY;
  private sentSince = 0;
  private lastQueued: number | undefined;
  private lastAt = 0;
  readonly stats: FramesLinkOutStats = {
    frames: 0,
    keys: 0,
    bytes: 0,
    paced: [0, 0, 0],
    chain: 0,
    waitKey: 0,
    keyAsks: 0,
    rateKbps: null,
  };

  constructor(options: FramesLinkOutOptions) {
    this.options = options;
  }

  /** True until a keyframe went out on this link. */
  get waitingForKey(): boolean {
    return this.needKey;
  }

  /**
   * A new link: send the retained keyframe at once, or ask upstream for one.
   * Call when the channels are open. A link that sent a keyframe before never
   * gets the retained one again: it would show an older picture.
   */
  start(now: number): void {
    if (this.primed || !this.open()) return;
    const retained = this.options.latestKey?.() ?? null;
    if (retained?.key && this.sendKey(retained)) return;
    this.askKey("start", now);
  }

  /** The receiver lost the chain (`{t: "key"}` from it): hold deltas until a keyframe. */
  keyWanted(now: number): void {
    this.needKey = true;
    this.askKey("child", now);
  }

  /** Bytes still queued on this link's channels. */
  queued(): number {
    return this.options.keyChannel.bufferedAmount + this.options.deltaChannel.bufferedAmount;
  }

  /** Offer one frame of the stream. Returns whether it went out on this link. */
  send(frame: FramesOutFrame, now: number): boolean {
    if (!this.open()) return false;
    if (!this.primed && !frame.key) {
      const retained = this.options.latestKey?.() ?? null;
      if (retained?.key && retained.seq !== frame.seq) this.sendKey(retained);
    }
    if (frame.key) return this.sendKey(frame);
    if (this.needKey) {
      this.stats.waitKey += 1;
      this.askKey("wait", now);
      return false;
    }
    if (!this.sent.includes(frame.ref)) {
      this.stats.chain += 1;
      if (frame.layer === 0) this.breakChain("chain", now);
      return false;
    }
    const budget = this.budget(now);
    if (this.queued() > budget * FRAMES_TUNING.dropAbove[frame.layer]) {
      this.stats.paced[frame.layer] += 1;
      if (frame.layer === 0) this.breakChain("behind", now);
      return false;
    }
    if (!this.put(this.options.deltaChannel, frame)) return false;
    this.stats.frames += 1;
    return true;
  }

  /**
   * About 120 ms of what this link drained lately, between 4 KB and 24 KB.
   * Only a busy link tells its rate; an idle one slowly forgets a low rate.
   */
  budget(now: number): number {
    const queued = this.queued();
    if (this.lastQueued === undefined) {
      this.resetSample(queued, now);
    } else if (now - this.lastAt > FRAMES_TUNING.rateSampleMinMs) {
      const drained = this.sentSince - (queued - this.lastQueued);
      if (this.lastQueued > 0) {
        const sample = Math.max(0, drained) / (now - this.lastAt);
        const weight = FRAMES_TUNING.rateSampleWeight;
        this.rate = Number.isFinite(this.rate)
          ? this.rate * (1 - weight) + sample * weight
          : sample;
      } else if (queued === 0) {
        this.rate *= FRAMES_TUNING.rateIdleGrowth;
      }
      this.resetSample(queued, now);
    }
    this.stats.rateKbps = Number.isFinite(this.rate) ? Math.round(this.rate * 8) : null;
    const wanted = this.rate * FRAMES_TUNING.budgetMs;
    return Math.max(FRAMES_TUNING.budgetMinBytes, Math.min(FRAMES_TUNING.budgetMaxBytes, wanted));
  }

  private resetSample(queued: number, now: number): void {
    this.lastQueued = queued;
    this.lastAt = now;
    this.sentSince = 0;
  }

  private open(): boolean {
    return (
      this.options.keyChannel.readyState === "open" &&
      this.options.deltaChannel.readyState === "open"
    );
  }

  private breakChain(reason: FramesKeyAskReason, now: number): void {
    this.needKey = true;
    this.askKey(reason, now);
  }

  private sendKey(frame: FramesOutFrame): boolean {
    if (!this.put(this.options.keyChannel, frame)) return false;
    this.needKey = false;
    this.primed = true;
    this.sent.length = 0;
    this.remember(frame.seq);
    this.stats.keys += 1;
    this.stats.frames += 1;
    return true;
  }

  /** Send every piece with this link's stream index. A send that throws counts as not sent. */
  private put(channel: FramesSendChannel, frame: FramesOutFrame): boolean {
    const pieces = frame.pieces.map((piece) => framePieceForStream(piece, this.options.stream));
    try {
      for (const piece of pieces) channel.send(piece);
    } catch {
      return false;
    }
    let bytes = 0;
    for (const piece of pieces) bytes += piece.byteLength;
    this.sentSince += bytes;
    this.stats.bytes += bytes;
    if (!frame.key) this.remember(frame.seq);
    return true;
  }

  private remember(seq: number): void {
    this.sent.push(seq);
    if (this.sent.length > FRAMES_TUNING.sentSeqMemory) this.sent.shift();
  }

  private askKey(reason: FramesKeyAskReason, now: number): void {
    if (now - this.keyAskedAt < FRAMES_TUNING.keyAskIntervalMs) return;
    if (this.queued() > this.budget(now) * FRAMES_TUNING.keyAskQueueShare) return;
    this.keyAskedAt = now;
    this.stats.keyAsks += 1;
    this.options.askKey(reason);
  }
}
