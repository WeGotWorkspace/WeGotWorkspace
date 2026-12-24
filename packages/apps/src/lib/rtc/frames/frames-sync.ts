import { FRAMES_SYNC_TUNING } from "@/lib/rtc/frames/frames-tuning";

/**
 * When to show each decoded frame (#2636, spec "Lip sync"). It runs in the
 * codec worker, between the decoder and the renderer, for every render path.
 *
 * - A frame is shown at `capture − offset + target`: its capture time on this
 *   clock (`offset` is sender minus viewer, from `FramesClock` on the page)
 *   plus the target delay.
 * - The target is the larger of the video delay (p90 of decode-to-capture over
 *   the last 3 s) and the audio delay of the sender's WebRTC audio track,
 *   which the page measures and sends in. Video thus waits for audio.
 * - The target moves by at most 10 ms per second, so the picture never jumps.
 *   For the first 2 s after the first frame it follows at once, so the first
 *   audio delay does not take seconds to slew in.
 * - A frame already later than its time is shown at once. No frame is held
 *   more than 300 ms after it was decoded.
 * - When several frames are due at once (a burst after a stall), only the
 *   newest is shown and the older ones are closed.
 * - Until the offset is known, frames are shown at once, as without sync.
 *
 * Every frame given to `push` is either passed to `show` or closed, once.
 */

/** A decoded frame: `timestamp` is the capture time on the sender's clock, µs. */
export type FramesSyncFrame = { readonly timestamp: number; close(): void };

export type FramesSyncReport = {
  /** Sender clock minus this clock, ms; null until known. */
  offset: number | null;
  /** The target delay now, ms; null before the first frame with a known offset. */
  target: number | null;
  /** p90 video delay (capture to decoded) over the window, ms. */
  video: number | null;
  /** Audio delay the page sent, ms. */
  audio: number | null;
  /**
   * Lip sync offset: median of (shown video delay − audio delay) over the
   * window, ms. Below zero, the picture runs ahead of the sound.
   */
  lipSync: number | null;
  /** Frames shown; closed unshown (burst or overflow); decoded after their time already. */
  shown: number;
  skipped: number;
  late: number;
  held: number;
  /** The decoder's queue when the report was sent (the worker adds it). */
  queue?: number;
};

type Held<F> = { frame: F; captureLocal: number; decodedAt: number };
type Sample = { at: number; ms: number };

/** The `p` percentile (0..1) of `values`, nearest rank; null when empty. */
export function framesPercentile(values: readonly number[], p: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((x, y) => x - y);
  const rank = Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1));
  return sorted[rank]!;
}

/**
 * The target delay with its slew limit. Pure: the caller gives the time.
 */
export class FramesSyncTarget {
  private readonly tuning: typeof FRAMES_SYNC_TUNING;
  private samples: Sample[] = [];
  private audio: number | null = null;
  private value: number | null = null;
  private lastUpdate = 0;
  private startedAt: number | null = null;

  constructor(tuning: typeof FRAMES_SYNC_TUNING = FRAMES_SYNC_TUNING) {
    this.tuning = tuning;
  }

  get current(): number | null {
    return this.value;
  }

  get audioDelay(): number | null {
    return this.audio;
  }

  /** p90 (by default) video delay over the window; null without samples. */
  get videoDelay(): number | null {
    return framesPercentile(
      this.samples.map((sample) => sample.ms),
      this.tuning.videoPercentile,
    );
  }

  setAudioDelay(ms: number | null): void {
    this.audio = ms !== null && Number.isFinite(ms) && ms >= 0 ? ms : null;
  }

  /** One decoded frame's delay from capture, on this clock. */
  videoSample(ms: number, now: number): void {
    if (!Number.isFinite(ms)) return;
    this.samples.push({ at: now, ms });
    this.startedAt ??= now;
  }

  /** What the target would be without the slew limit; null without video. */
  wanted(now: number): number | null {
    this.expire(now);
    const video = this.videoDelay;
    if (video === null) return null;
    return Math.max(video + this.tuning.videoMarginMs, this.audio ?? 0);
  }

  /** Move the target toward what is wanted and return it. */
  update(now: number): number | null {
    const want = this.wanted(now);
    const elapsed = Math.max(0, now - this.lastUpdate);
    this.lastUpdate = now;
    if (want === null) return this.value;
    const settling = this.startedAt !== null && now - this.startedAt < this.tuning.settleMs;
    if (this.value === null || settling) {
      this.value = want;
      return this.value;
    }
    const step = (this.tuning.slewMsPerS * elapsed) / 1000;
    this.value += Math.max(-step, Math.min(step, want - this.value));
    return this.value;
  }

  /** Forget everything: a new stream from another sender. */
  reset(): void {
    this.samples = [];
    this.value = null;
    this.startedAt = null;
  }

  private expire(now: number): void {
    const from = now - this.tuning.videoWindowMs;
    if (this.samples.length > 0 && this.samples[0]!.at < from) {
      this.samples = this.samples.filter((sample) => sample.at >= from);
    }
  }
}

export type FramesSyncOptions<F extends FramesSyncFrame> = {
  /** Show one frame; it owns the frame from then on. */
  show: (frame: F) => void;
  tuning?: typeof FRAMES_SYNC_TUNING;
};

/** Holds decoded frames of one stream until their time. */
export class FramesSync<F extends FramesSyncFrame> {
  private readonly options: FramesSyncOptions<F>;
  private readonly tuning: typeof FRAMES_SYNC_TUNING;
  readonly target: FramesSyncTarget;
  private offset: number | null = null;
  private held: Held<F>[] = [];
  private lipSync: Sample[] = [];
  private closed = false;
  private counts = { shown: 0, skipped: 0, late: 0 };

  constructor(options: FramesSyncOptions<F>) {
    this.options = options;
    this.tuning = options.tuning ?? FRAMES_SYNC_TUNING;
    this.target = new FramesSyncTarget(this.tuning);
  }

  /** Sender clock minus this clock, ms, or null while unknown. */
  setOffset(offset: number | null): void {
    this.offset = offset !== null && Number.isFinite(offset) ? offset : null;
  }

  setAudioDelay(ms: number | null): void {
    this.target.setAudioDelay(ms);
  }

  /** A decoded frame, at `now` on this clock. Shows what is due. */
  push(frame: F, now: number): void {
    if (this.closed) {
      frame.close();
      return;
    }
    if (this.offset === null) {
      // Nothing to sync against yet: show at once, as without lip sync.
      this.showFrame(frame, null, now);
      return;
    }
    const captureLocal = frame.timestamp / 1000 - this.offset;
    this.target.videoSample(now - captureLocal, now);
    const current = this.target.update(now);
    // Already past its time when it was decoded: it shows at once.
    if (current !== null && captureLocal + current < now) this.counts.late += 1;
    this.held.push({ frame, captureLocal, decodedAt: now });
    this.held.sort((x, y) => x.captureLocal - y.captureLocal);
    while (this.held.length > this.tuning.maxHeldFrames) this.drop(this.held.shift()!);
    this.release(now);
  }

  /** Show the newest frame that is due, and close older due ones. */
  release(now: number): void {
    const target = this.target.update(now);
    if (this.closed || this.held.length === 0 || target === null) return;
    let last = -1;
    for (let index = 0; index < this.held.length; index += 1) {
      if (this.due(this.held[index]!, target) > now) break;
      last = index;
    }
    if (last < 0) return;
    const due = this.held.splice(0, last + 1);
    const newest = due.pop()!;
    for (const entry of due) this.drop(entry);
    this.showFrame(newest.frame, newest.captureLocal, now);
  }

  /** When the next held frame is due on this clock; null when none is held. */
  nextDue(now: number): number | null {
    const first = this.held[0];
    if (!first) return null;
    const target = this.target.update(now);
    return target === null ? now : this.due(first, target);
  }

  report(now: number): FramesSyncReport {
    this.expireLipSync(now);
    return {
      offset: this.offset,
      target: this.target.current,
      video: this.target.videoDelay,
      audio: this.target.audioDelay,
      lipSync: framesPercentile(
        this.lipSync.map((sample) => sample.ms),
        0.5,
      ),
      shown: this.counts.shown,
      skipped: this.counts.skipped,
      late: this.counts.late,
      held: this.held.length,
    };
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    for (const entry of this.held) entry.frame.close();
    this.held = [];
  }

  private due(entry: Held<F>, target: number): number {
    return Math.min(entry.captureLocal + target, entry.decodedAt + this.tuning.maxHoldMs);
  }

  private drop(entry: Held<F>): void {
    this.counts.skipped += 1;
    entry.frame.close();
  }

  private showFrame(frame: F, captureLocal: number | null, now: number): void {
    this.counts.shown += 1;
    const audio = this.target.audioDelay;
    if (captureLocal !== null && audio !== null) {
      this.lipSync.push({ at: now, ms: now - captureLocal - audio });
      this.expireLipSync(now);
    }
    this.options.show(frame);
  }

  private expireLipSync(now: number): void {
    const from = now - this.tuning.lipSyncWindowMs;
    if (this.lipSync.length > 0 && this.lipSync[0]!.at < from) {
      this.lipSync = this.lipSync.filter((sample) => sample.at >= from);
    }
  }
}
