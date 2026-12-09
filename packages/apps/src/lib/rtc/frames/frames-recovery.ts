import type { FramesKeyAskReason } from "@/lib/rtc/frames/frames-link-out";
import type { FramesKeyAskWhy } from "@/lib/rtc/frames/frames-receiver";
import { FRAMES_TUNING } from "@/lib/rtc/frames/frames-tuning";

/**
 * Recovery for the video frames path (#2635, spec "Relay", "Receiver" and
 * "Switching between carriers"). Three small parts the carrier wires up; none
 * of them touches a channel, a timer or the tree itself:
 *
 * - `FramesKeyUpstream`, one per stream per hop (the sender, or a relay):
 *   every keyframe wish from below goes through it, from any number of child
 *   links and from the hop's own receiver. It passes at most one ask upstream
 *   per 500 ms, so the children of a relay that broke make one request at
 *   the sender, and the encoder's 300 ms coalescing (`FramesEncoder`) turns
 *   what is left into one keyframe. While a wish is open and no keyframe came
 *   down, it asks again on `tick`, under the same throttle, so a keyframe
 *   that rate control dropped still comes.
 * - `FramesStallWatch`, one per received stream at a viewer: no decoded frame
 *   for about 1 s (3 s for a share) means fall back to direct video. The
 *   timeout is scaled by a random 0.9–1.2 per watch, so the children of a
 *   relay that stops do not all fall back to the sender at the same moment.
 * - `FramesSlowWatch`, next to it: a link that stays under a quarter of the
 *   frame rate (slower than T0) for 3 s is reported once, and the carrier
 *   moves that child to the small rung or to direct video.
 *
 * The per-link half of the rules (ask only once the queue to that child has
 * drained, hold deltas until a keyframe) lives in `FramesLinkOut`, and the
 * receiver half (ask at once when no keyframe was decoded, again every
 * 500 ms) in `FramesReceiver`.
 */

/** Why a hop asked upstream: a downstream reason, or its own retry. */
export type FramesUpstreamAskReason = FramesKeyAskReason | FramesKeyAskWhy | "retry";

export type FramesKeyUpstreamOptions = {
  /**
   * Ask the next hop up for a keyframe: `encoder.requestKey()` at the sender,
   * `{t: "key", idx}` on the parent link's `vctl` at a relay.
   */
  send: (reason: FramesUpstreamAskReason) => void;
};

export type FramesKeyUpstreamStats = {
  /** Wishes from below. */
  asks: number;
  /** Asks that went upstream, retries included. */
  sent: number;
  /** Wishes that an ask already on its way covered. */
  absorbed: number;
  /** Asks sent again because no keyframe came down. */
  retries: number;
};

export class FramesKeyUpstream {
  private readonly options: FramesKeyUpstreamOptions;
  private sentAt = Number.NEGATIVE_INFINITY;
  /** Time of the last wish; null while none is open. */
  private wantedAt: number | null = null;
  readonly stats: FramesKeyUpstreamStats = { asks: 0, sent: 0, absorbed: 0, retries: 0 };

  constructor(options: FramesKeyUpstreamOptions) {
    this.options = options;
  }

  /** True while a wish is open and no keyframe came down since. */
  get wanted(): boolean {
    return this.wantedAt !== null;
  }

  /** Someone below needs a keyframe. Goes up at once unless an ask went up in the last 500 ms. */
  ask(reason: FramesUpstreamAskReason, now: number): void {
    this.stats.asks += 1;
    this.wantedAt = now;
    if (!this.mayAsk(now)) {
      this.stats.absorbed += 1;
      return;
    }
    this.send(reason, now);
  }

  /** A keyframe of this stream came down through this hop: every open wish is met. */
  keyPassed(): void {
    this.wantedAt = null;
  }

  /**
   * Retry: a wish still open after the throttle, with no keyframe since, asks
   * again. A wish nobody repeated within `keyWantTtlMs` is dropped, so a hop
   * whose children all left stops asking.
   */
  tick(now: number): void {
    if (this.wantedAt === null) return;
    if (now - this.wantedAt > FRAMES_TUNING.keyWantTtlMs) {
      this.wantedAt = null;
      return;
    }
    if (!this.mayAsk(now)) return;
    this.stats.retries += 1;
    this.send("retry", now);
  }

  /** The upstream link was replaced: the next wish goes up at once. */
  reset(): void {
    this.sentAt = Number.NEGATIVE_INFINITY;
    this.wantedAt = null;
  }

  private mayAsk(now: number): boolean {
    return now - this.sentAt >= FRAMES_TUNING.keyAskIntervalMs;
  }

  private send(reason: FramesUpstreamAskReason, now: number): void {
    this.sentAt = now;
    this.stats.sent += 1;
    this.options.send(reason);
  }
}

export type FramesStreamWatchKind = "camera" | "share";

/**
 * The stall timeout of one watch: 1 s for a camera, 3 s for a share, scaled
 * by a random factor in `stallJitter` (0.9–1.2).
 */
export function framesStallTimeoutMs(
  kind: FramesStreamWatchKind,
  random: () => number = Math.random,
): number {
  const base = kind === "share" ? FRAMES_TUNING.stallShareMs : FRAMES_TUNING.stallCameraMs;
  const [min, max] = FRAMES_TUNING.stallJitter;
  const value = random();
  const draw = Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0.5;
  return Math.round(base * (min + (max - min) * draw));
}

export type FramesStallWatchOptions = {
  kind: FramesStreamWatchKind;
  /** Called once per stall; the carrier swaps back to direct video and sends `relay-direct`. */
  onStall: (sinceMs: number) => void;
  /** For tests. */
  random?: () => number;
};

/**
 * No decoded frame for the stall timeout: fall back. Armed when a viewer
 * starts waiting on frames for a sender; a decoded frame restarts the clock.
 * After a stall it stays quiet until armed again, with a new random timeout.
 */
export class FramesStallWatch {
  private readonly options: FramesStallWatchOptions;
  private timeout: number;
  /** Time of the last decoded frame, or of arming; null while disarmed. */
  private lastAt: number | null = null;
  stalls = 0;

  constructor(options: FramesStallWatchOptions) {
    this.options = options;
    this.timeout = this.draw();
  }

  /** This watch's timeout in ms, jitter included. */
  get timeoutMs(): number {
    return this.timeout;
  }

  get armed(): boolean {
    return this.lastAt !== null;
  }

  /** Start watching: the stream was announced, or the viewer moved back onto frames. */
  arm(now: number): void {
    this.lastAt = now;
  }

  disarm(): void {
    this.lastAt = null;
  }

  /** A frame of the stream was decoded. */
  shown(now: number): void {
    if (this.lastAt !== null) this.lastAt = Math.max(this.lastAt, now);
  }

  /** Returns true when the stream stalled on this tick. */
  tick(now: number): boolean {
    if (this.lastAt === null) return false;
    const since = now - this.lastAt;
    if (since < this.timeout) return false;
    this.lastAt = null;
    this.stalls += 1;
    this.timeout = this.draw();
    this.options.onStall(since);
    return true;
  }

  private draw(): number {
    return framesStallTimeoutMs(this.options.kind, this.options.random);
  }
}

export type FramesSlowWatchOptions = {
  /** Called once each time the link turns slow for `slowAfterMs`. */
  onSlow: () => void;
  /** The stream's frame rate; the main rung's by default. */
  framerate?: number;
};

/**
 * A link slower than T0: fewer decoded frames per 1 s window than a quarter
 * of the frame rate (with some room), for 3 s. One report per slow spell;
 * once the rate is back above the line it may report again later.
 */
export class FramesSlowWatch {
  private readonly options: FramesSlowWatchOptions;
  /** Decoded frame times inside the window, oldest first. */
  private readonly times: number[] = [];
  private startedAt: number | null = null;
  private slowSince: number | null = null;
  private reported = false;
  reports = 0;

  constructor(options: FramesSlowWatchOptions) {
    this.options = options;
  }

  /** Frames per window below which the link counts as slow. */
  get line(): number {
    const framerate = this.options.framerate ?? FRAMES_TUNING.framerate;
    return framerate * FRAMES_TUNING.slowBelowShare * (FRAMES_TUNING.slowWindowMs / 1000);
  }

  /** True while the link has been under the line for `slowAfterMs`. */
  get slow(): boolean {
    return this.reported;
  }

  /** Start counting, from a fresh stream or after the child moved. */
  reset(now: number): void {
    this.times.length = 0;
    this.startedAt = now;
    this.slowSince = null;
    this.reported = false;
  }

  shown(now: number): void {
    this.startedAt ??= now;
    this.times.push(now);
    this.prune(now);
  }

  /** Returns true when the link turned slow on this tick. */
  tick(now: number): boolean {
    if (this.startedAt === null) return false;
    this.prune(now);
    // The first window is not full yet: decide nothing.
    if (now - this.startedAt < FRAMES_TUNING.slowWindowMs) return false;
    if (this.times.length >= this.line) {
      this.slowSince = null;
      this.reported = false;
      return false;
    }
    this.slowSince ??= now;
    if (this.reported || now - this.slowSince < FRAMES_TUNING.slowAfterMs) return false;
    this.reported = true;
    this.reports += 1;
    this.options.onSlow();
    return true;
  }

  private prune(now: number): void {
    const from = now - FRAMES_TUNING.slowWindowMs;
    while (this.times.length > 0 && (this.times[0] as number) <= from) this.times.shift();
  }
}
