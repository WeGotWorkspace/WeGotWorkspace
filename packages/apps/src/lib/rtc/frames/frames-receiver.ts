import { framesControlText } from "@/lib/rtc/frames/frames-control";
import { FRAMES_TUNING } from "@/lib/rtc/frames/frames-tuning";
import type { FramesCodecId, FramesFrameMeta } from "@/lib/rtc/frames/frames-wire";

/**
 * One incoming video stream on one link (#2633, spec "Receiver"). It runs on
 * the main thread next to the reassembler and decides which frames go to the
 * decoder, in seq order:
 *
 * - A frame is passed on only when it is a keyframe, or its `ref` was passed
 *   on before. The decoder never gets a frame it cannot decode.
 * - A lost T2 breaks nothing. A lost T1 skips only the T2 frames that need it.
 *   A lost T0 makes every later delta undecodable: the receiver waits for a
 *   keyframe and asks for one.
 * - With no decoded keyframe yet (a late joiner, or after a decoder error) it
 *   sends `{t: "key", idx}` at once, and again at most every 500 ms while none
 *   arrives. A delta whose `ref` it never saw counts as "no keyframe yet",
 *   not as a loss.
 * - A missing seq is waited for 40 ms, then counted as lost; a later keyframe
 *   ends the wait at once.
 *
 * Frames are passed on as soon as they are decodable; timed display is the
 * lip sync slice (#2636). `tick` runs the gap timer and the repeated key ask;
 * the owner calls it from its own timer.
 */

/** A complete frame from the reassembler (`FramesAssembled` fits). */
export type FramesReceivedFrame = Pick<
  FramesFrameMeta,
  "key" | "configChange" | "layer" | "codec" | "seq" | "ref" | "capture"
> & { data: Uint8Array };

/** What the decoder gets: one frame it can decode, with the announced coded size. */
export type FramesDecodeInput = {
  key: boolean;
  configChange: boolean;
  codec: FramesCodecId;
  seq: number;
  capture: number;
  data: Uint8Array;
  width: number;
  height: number;
};

/** The `vctl` announce of this stream, as far as the receiver needs it. */
export type FramesStreamInfo = {
  sender: string;
  /**
   * Camera or share. A switch (#2639) is a new encoder with its own seqs, so
   * the stream starts over as for another sender. Absent counts as camera.
   */
  kind?: "camera" | "share";
  codec: FramesCodecId;
  w: number;
  h: number;
};

export type FramesKeyAskWhy = "start" | "wait" | "loss" | "error";

export type FramesReceiverOptions = {
  /** This stream's index on its link. */
  idx: number;
  /** Send one text message on the link's `vctl` channel. */
  sendControl: (text: string) => void;
  /** Hand one decodable frame to the decoder, in order. */
  decode: (frame: FramesDecodeInput) => void;
  onKeyAsk?: (why: FramesKeyAskWhy) => void;
};

export type FramesReceiverStats = {
  frames: number;
  keys: number;
  /** Frames handed to the decoder. */
  decoded: number;
  /** Deltas that arrived before any keyframe was decoded. */
  waitKey: number;
  /** Frames older than the next seq to decode. */
  late: number;
  /** Seqs that never arrived in time. */
  lost: number;
  /** Deltas skipped because their `ref` was not decoded, per temporal layer. */
  skipped: [number, number, number];
  /** Complete frames dropped because too many were waiting. */
  evicted: number;
  keyAsks: number;
  decoderErrors: number;
};

export class FramesReceiver {
  private readonly options: FramesReceiverOptions;
  private info: FramesStreamInfo | null = null;
  private readonly pending = new Map<number, FramesReceivedFrame>();
  private pendingBytes = 0;
  /** Next seq to hand on; -1 while waiting for a keyframe. */
  private next = -1;
  /** Highest seq handed to the decoder since the last reset. */
  private handed = -1;
  /** A keyframe was decoded since the last reset. */
  private keyed = false;
  /** A T0 was lost after the last keyframe: nothing decodes until the next one. */
  private broken = false;
  private gapSince: number | null = null;
  private keyAskedAt = Number.NEGATIVE_INFINITY;
  /** Seqs handed to the decoder lately, oldest first. */
  private readonly decodedSeqs: number[] = [];
  readonly stats: FramesReceiverStats = {
    frames: 0,
    keys: 0,
    decoded: 0,
    waitKey: 0,
    late: 0,
    lost: 0,
    skipped: [0, 0, 0],
    evicted: 0,
    keyAsks: 0,
    decoderErrors: 0,
  };

  constructor(options: FramesReceiverOptions) {
    this.options = options;
  }

  get idx(): number {
    return this.options.idx;
  }

  get stream(): FramesStreamInfo | null {
    return this.info;
  }

  /** True while no keyframe was decoded, or the chain is broken. */
  get needsKey(): boolean {
    return !this.keyed || this.broken;
  }

  /**
   * The stream was announced on `vctl`. A new stream (or another sender on the
   * same index) starts over and asks for a keyframe at once. A re-announce of
   * the same sender (a codec or size change) only updates the coded size; the
   * change itself arrives as a keyframe with the config-change flag.
   */
  announce(info: FramesStreamInfo, now: number): void {
    const fresh =
      !this.info ||
      this.info.sender !== info.sender ||
      (this.info.kind ?? "camera") !== (info.kind ?? "camera");
    this.info = { ...info };
    if (!fresh) return;
    this.reset();
    this.askKey("start", now, true);
  }

  /** One complete frame of this stream. */
  push(frame: FramesReceivedFrame, now: number): void {
    if (!this.info) return;
    this.stats.frames += 1;
    if (frame.key) this.stats.keys += 1;
    if (frame.seq <= this.handed || (this.next >= 0 && frame.seq < this.next)) {
      this.stats.late += 1;
      return;
    }
    if (this.pending.has(frame.seq)) return;
    if (frame.key && this.needsKey) this.startAt(frame.seq);
    else if (!frame.key && this.next < 0) {
      // Waiting for a keyframe: keep the delta in case the keyframe it follows
      // is still on its way on the reliable channel, and ask.
      if (!this.keyed) this.stats.waitKey += 1;
      this.askKey(this.keyed ? "loss" : "wait", now);
    }
    this.pending.set(frame.seq, frame);
    this.pendingBytes += frame.data.byteLength;
    // Pump first: the frame at `next` (the starting keyframe) is handed on
    // before the bound may evict the lowest seq.
    this.pump(now);
    this.bound();
  }

  /** Gap timer and repeated key asks. */
  tick(now: number): void {
    this.pump(now);
    if (this.needsKey) this.askKey(this.keyed ? "loss" : "wait", now);
  }

  /** The decoder failed and was reset: start over from a keyframe. */
  decoderError(now: number): void {
    this.stats.decoderErrors += 1;
    this.reset();
    this.askKey("error", now);
  }

  close(): void {
    this.clearPending();
    this.info = null;
  }

  private reset(): void {
    this.clearPending();
    this.decodedSeqs.length = 0;
    this.next = -1;
    this.handed = -1;
    this.keyed = false;
    this.broken = false;
    this.gapSince = null;
  }

  /** A keyframe starts the chain: everything older is dropped. */
  private startAt(seq: number): void {
    for (const pendingSeq of this.pending.keys()) {
      if (pendingSeq < seq) this.release(pendingSeq);
    }
    this.next = seq;
    this.gapSince = null;
  }

  /** At most `receiverMaxPending` frames and `receiverMaxPendingBytes`; the lowest seq goes. */
  private bound(): void {
    while (
      this.pending.size > FRAMES_TUNING.receiverMaxPending ||
      this.pendingBytes > FRAMES_TUNING.receiverMaxPendingBytes
    ) {
      this.release(Math.min(...this.pending.keys()));
      this.stats.evicted += 1;
    }
  }

  private release(seq: number): void {
    const frame = this.pending.get(seq);
    if (!frame) return;
    this.pending.delete(seq);
    this.pendingBytes -= frame.data.byteLength;
  }

  private clearPending(): void {
    this.pending.clear();
    this.pendingBytes = 0;
  }

  private pump(now: number): void {
    while (this.next >= 0) {
      const frame = this.pending.get(this.next);
      if (frame) {
        this.release(this.next);
        this.next = frame.seq + 1;
        this.gapSince = null;
        this.handle(frame, now);
        continue;
      }
      if (!this.skipGap(now)) return;
    }
  }

  /** Whether the missing `next` may be given up on now. */
  private skipGap(now: number): boolean {
    let later = Number.POSITIVE_INFINITY;
    let laterKey = false;
    for (const [seq, frame] of this.pending) {
      if (seq <= this.next) continue;
      later = Math.min(later, seq);
      if (frame.key) laterKey = true;
    }
    if (later === Number.POSITIVE_INFINITY) {
      this.gapSince = null;
      return false;
    }
    if (!laterKey) {
      this.gapSince ??= now;
      if (now - this.gapSince < FRAMES_TUNING.gapWaitMs) return false;
    }
    this.stats.lost += later - this.next;
    this.next = later;
    this.gapSince = null;
    return true;
  }

  private handle(frame: FramesReceivedFrame, now: number): void {
    const decodable =
      frame.key || (this.keyed && !this.broken && this.decodedSeqs.includes(frame.ref));
    if (!decodable) {
      this.stats.skipped[frame.layer] += 1;
      if (frame.layer === 0) {
        // Every later delta needs this one: hold them until a keyframe, which
        // may still arrive with a lower seq than deltas already here.
        this.broken = true;
        this.next = -1;
        this.askKey("loss", now);
      }
      return;
    }
    if (frame.key) {
      this.keyed = true;
      this.broken = false;
    }
    this.handed = frame.seq;
    this.remember(frame.seq);
    this.stats.decoded += 1;
    const info = this.info as FramesStreamInfo;
    this.options.decode({
      key: frame.key,
      configChange: frame.configChange,
      codec: frame.codec,
      seq: frame.seq,
      capture: frame.capture,
      data: frame.data,
      width: info.w,
      height: info.h,
    });
  }

  private remember(seq: number): void {
    this.decodedSeqs.push(seq);
    if (this.decodedSeqs.length > FRAMES_TUNING.decodedSeqMemory) this.decodedSeqs.shift();
  }

  private askKey(why: FramesKeyAskWhy, now: number, force = false): void {
    if (!force && now - this.keyAskedAt < FRAMES_TUNING.keyAskIntervalMs) return;
    this.keyAskedAt = now;
    this.stats.keyAsks += 1;
    this.options.onKeyAsk?.(why);
    this.options.sendControl(framesControlText({ t: "key", idx: this.options.idx }));
  }
}
