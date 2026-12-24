import {
  FramesEncoder,
  type FramesEncodedFrame,
  type FramesEncoderDeps,
  type FramesEncoderReady,
  type FramesEncoderStats,
  type FramesEncoderStep,
  type FramesFrameLike,
} from "@/lib/rtc/frames/frames-encoder";
import { FRAMES_TUNING } from "@/lib/rtc/frames/frames-tuning";
import type { FramesCodecId, FramesRung } from "@/lib/rtc/frames/frames-wire";

/**
 * One camera's encoders: the main rung, plus the small rung while a receiver
 * wants it (#2638, spec "Small rung").
 *
 * - The small rung is a second `FramesEncoder` (rung 1, 320×180, about
 *   150 kbps, `L1T3` where accepted) in the main rung's codec. It gets a
 *   `clone()` of every camera frame the main rung gets; each encoder closes
 *   its own frame.
 * - `setSmall(true)` opens it, `setSmall(false)` closes it. The owner decides
 *   when (`FramesSmallRungSwitch` in `frames-rung.ts`).
 * - A codec switch of the main rung (`setStep`) moves the small rung to the
 *   same codec; the small rung keeps its own size.
 * - A failing small rung closes only itself (`onSmallStop`); the main rung
 *   keeps going.
 * - Outputs of both rungs go to one `onFrame`; `frame.rung` tells them apart,
 *   and each rung has its own seq space (its own stream on every link).
 */

/** A camera frame both rungs can encode: the small rung gets a clone. */
export type FramesClonableFrame = FramesFrameLike & { clone(): FramesFrameLike };

export type FramesRungEncoderOptions = {
  onFrame(frame: FramesEncodedFrame): void;
  /** The main rung failed; both rungs are closed. */
  onError?(error: Error): void;
  /** The small rung stopped on its own (it failed, or this browser cannot encode it). */
  onSmallStop?(message: string): void;
  codec?: FramesCodecId;
  maxWidth?: number;
  maxHeight?: number;
  bitrate?: number;
  /** The main encoder's rung: 0 for a camera, 2 for a share (#2639). */
  rung?: 0 | 2;
  framerate?: number;
  contentHint?: string;
  /**
   * Send the last frame again after this long without a new one (a share,
   * #2639: a still screen gives no frames). Off when absent.
   */
  repeatIdleMs?: number;
  /**
   * Encode at most this many frames a second (a share, #2639: a screen capture
   * gives up to 30). Frames that come early are dropped; with `repeatIdleMs`
   * the latest dropped one is sent once it is due, so a screen that just went
   * still shows its last state. Off when absent.
   */
  maxFramerate?: number;
  /**
   * The seq each rung's first output follows. A stream that is stopped and
   * started again often gets its old link index back, where a relay still keeps
   * the old keyframe; seqs that go on from the old ones keep that keyframe from
   * looking newer than every new frame (#2761).
   */
  afterSeq?: Partial<Record<FramesRung, number>>;
  /** A copy of `frame` with another timestamp; `new VideoFrame(frame, {timestamp})` by default. */
  retime?: (frame: FramesClonableFrame, timestamp: number) => FramesClonableFrame;
  deps?: Partial<FramesEncoderDeps>;
};

export type FramesRungEncoderStats = FramesEncoderStats & {
  /** The small rung's encoder, null while it is off. */
  small: FramesEncoderStats | null;
};

export class FramesRungEncoder {
  private readonly options: FramesRungEncoderOptions;
  private readonly main: FramesEncoder;
  private small: FramesEncoder | null = null;
  /** The small rung's last seq when it closed: an encoder opened later goes on from it (#2761). */
  private smallSeq: number;
  /** The codec the main rung runs or switches to; the small rung follows it. */
  private codec: FramesCodecId;
  /** Idle repeat: a copy of the last frame, and when it came (monotonic ms). */
  private last: FramesClonableFrame | null = null;
  private lastAt = 0;
  private lastTimestamp = 0;
  repeats = 0;
  /** Frame cap: µs between encoded frames, when the next one is due, and a newer frame waits. */
  private readonly intervalUs: number;
  private nextDue = Number.NEGATIVE_INFINITY;
  private pending = false;
  /** Frames the cap dropped. */
  capped = 0;

  constructor(options: FramesRungEncoderOptions) {
    this.options = options;
    this.codec = options.codec ?? 0;
    this.smallSeq = options.afterSeq?.[1] ?? 0;
    const cap = options.maxFramerate;
    this.intervalUs = cap && cap > 0 ? 1_000_000 / cap : 0;
    this.main = new FramesEncoder({
      codec: this.codec,
      rung: options.rung ?? 0,
      maxWidth: options.maxWidth,
      maxHeight: options.maxHeight,
      bitrate: options.bitrate,
      framerate: options.framerate,
      contentHint: options.contentHint,
      afterSeq: options.afterSeq?.[options.rung ?? 0],
      deps: options.deps,
      onFrame: (frame) => options.onFrame(frame),
      onError: (error) => {
        this.closeSmall();
        options.onError?.(error);
      },
    });
  }

  get state() {
    return this.main.state;
  }

  /** True while the small rung is open (configuring or encoding). */
  get smallOn(): boolean {
    return this.small !== null;
  }

  configure(): Promise<FramesEncoderReady | null> {
    return this.main.configure();
  }

  /** Encode one camera frame on every open rung. Takes ownership of `frame`. */
  encode(frame: FramesClonableFrame, capture: number): void {
    if (this.options.repeatIdleMs) this.keep(frame);
    if (this.intervalUs > 0) {
      if (frame.timestamp < this.nextDue) {
        this.capped += 1;
        this.pending = this.last !== null;
        frame.close();
        return;
      }
      this.due(frame.timestamp);
    }
    this.encodeNow(frame, capture);
  }

  /** The frame cap sent a frame at `timestamp`: the next one is due an interval later. */
  private due(timestamp: number): void {
    const gap = timestamp - this.nextDue;
    // Keep the average rate over a steady capture; start over after a pause.
    this.nextDue =
      gap > this.intervalUs ? timestamp + this.intervalUs : this.nextDue + this.intervalUs;
    this.pending = false;
  }

  /**
   * Idle repeat (#2639): when no frame came for `repeatIdleMs`, encode the
   * last one again with a later timestamp. `now` is monotonic ms, `capture`
   * the wall clock the capture times are on.
   */
  repeatIfIdle(now: number, capture: number): void {
    const idle = this.options.repeatIdleMs;
    const last = this.last;
    if (this.pending && last && this.main.state === "ready") {
      // The cap dropped the latest frame and nothing newer came: send it now it is due.
      if ((now - this.lastAt) * 1000 < this.intervalUs) return;
      let copy: FramesClonableFrame | null = null;
      try {
        copy = last.clone() as FramesClonableFrame;
      } catch {
        this.pending = false;
        return;
      }
      this.due(last.timestamp);
      this.encodeNow(copy, capture);
      return;
    }
    if (!idle || !last || this.main.state !== "ready" || now - this.lastAt < idle) return;
    const timestamp = this.lastTimestamp + Math.max(1, Math.round((now - this.lastAt) * 1000));
    let copy: FramesClonableFrame | null = null;
    try {
      copy = (this.options.retime ?? retimeVideoFrame)(last, timestamp);
    } catch {
      return;
    }
    this.lastAt = now;
    this.lastTimestamp = timestamp;
    this.repeats += 1;
    this.encodeNow(copy, capture);
  }

  private keep(frame: FramesClonableFrame): void {
    let copy: FramesClonableFrame | null = null;
    try {
      copy = frame.clone() as FramesClonableFrame;
    } catch {
      return;
    }
    this.last?.close();
    this.last = copy;
    this.lastAt = (this.options.deps?.now ?? (() => performance.now()))();
    this.lastTimestamp = frame.timestamp;
  }

  private encodeNow(frame: FramesClonableFrame, capture: number): void {
    const small = this.small;
    if (small && small.state === "ready" && this.main.state === "ready") {
      let copy: FramesFrameLike | null = null;
      try {
        copy = frame.clone();
      } catch {
        // A closed or detached frame: the main rung counts it as dropped.
      }
      if (copy) small.encode(copy, capture);
    }
    this.main.encode(frame, capture);
  }

  /** Open or close the small rung. Opening twice or closing twice does nothing. */
  setSmall(on: boolean): void {
    if (!on) {
      this.closeSmall();
      return;
    }
    if (this.small || this.main.state === "closed") return;
    const small = new FramesEncoder({
      codec: this.codec,
      rung: 1,
      maxWidth: FRAMES_TUNING.smallWidth,
      maxHeight: FRAMES_TUNING.smallHeight,
      bitrate: FRAMES_TUNING.smallBitrate,
      afterSeq: this.smallSeq,
      deps: this.options.deps,
      onFrame: (frame) => {
        if (this.small === small) this.options.onFrame(frame);
      },
      onError: (error) => this.smallStopped(small, error.message),
    });
    this.small = small;
    void small
      .configure({ width: FRAMES_TUNING.smallWidth, height: FRAMES_TUNING.smallHeight })
      .then((ready) => {
        if (!ready) this.smallStopped(small, "codec not supported");
      });
  }

  /** Ask a rung for a keyframe. A closed small rung ignores it. */
  requestKey(rung: FramesRung = 0): void {
    if (rung === 1) this.small?.requestKey();
    else this.main.requestKey();
  }

  /**
   * Switch the main rung's codec or size (#2637); an open small rung moves to
   * the same codec at its own size. Resolves with the main rung's answer.
   */
  async setStep(step: FramesEncoderStep): Promise<boolean> {
    const ok = await this.main.setStep(step);
    if (!ok) return false;
    const codecChanged = step.codec !== this.codec;
    this.codec = step.codec;
    const small = this.small;
    if (small && codecChanged) {
      const moved = await small.setStep({
        codec: step.codec,
        width: FRAMES_TUNING.smallWidth,
        height: FRAMES_TUNING.smallHeight,
      });
      // Not in the room codec any more: receivers could not decode it.
      if (!moved && this.small === small) this.smallStopped(small, "codec switch failed");
    }
    return true;
  }

  stats(): FramesRungEncoderStats {
    return { ...this.main.stats(), small: this.small?.stats() ?? null };
  }

  close(): void {
    this.closeSmall();
    this.main.close();
    this.last?.close();
    this.last = null;
  }

  private closeSmall(): void {
    const small = this.small;
    this.small = null;
    if (small) this.smallSeq = small.lastSeq;
    small?.close();
  }

  private smallStopped(small: FramesEncoder, message: string): void {
    if (this.small !== small) return;
    this.closeSmall();
    this.options.onSmallStop?.(message);
  }
}

/** The default idle-repeat copy: the same picture with a later timestamp. */
function retimeVideoFrame(frame: FramesClonableFrame, timestamp: number): FramesClonableFrame {
  return new VideoFrame(frame as unknown as VideoFrame, {
    timestamp,
  }) as unknown as FramesClonableFrame;
}
