import { framesControlText } from "@/lib/rtc/frames/frames-control";
import { FRAMES_SYNC_TUNING } from "@/lib/rtc/frames/frames-tuning";

/**
 * Clock offset to one frame sender (#2636, spec "Lip sync"). Capture times on
 * the wire are on the sender's wall clock (`performance.timeOrigin +
 * performance.now()`); a viewer needs them on its own clock to show a frame
 * at the right time.
 *
 * - The viewer pings the sender on `vctl` over its own direct link to that
 *   sender, every 2 s: `{t: "ping", a}`, `a` on the viewer's clock.
 * - The sender answers at once with `{t: "pong", a, b}`, `b` on its clock.
 * - Each pong is one sample: round trip `rtt = now - a`, offset
 *   `b - (a + now) / 2` (sender minus viewer, NTP style).
 * - The estimate is the median offset of the 5 samples with the lowest round
 *   trip of the last 30 s. A slow round trip is an uneven one, so its offset is
 *   the least trustworthy.
 *
 * Relays never touch capture times, so the offset to the original sender is
 * right for frames that came through a relay too. A pong is accepted only
 * for a ping this clock sent and has not seen answered, so a peer cannot feed
 * it made-up samples.
 */

export type FramesClockSample = { at: number; rtt: number; offset: number };

/** This page's wall clock in ms, the clock capture times are on. */
export function framesWallNow(): number {
  return performance.timeOrigin + performance.now();
}

/** The sender side: the answer to a ping, on the sender's clock. */
export function framesPongText(a: number, now: number): string {
  return framesControlText({ t: "pong", a, b: now });
}

export class FramesClock {
  private readonly tuning: typeof FRAMES_SYNC_TUNING;
  private samples: FramesClockSample[] = [];
  /** `a` of pings sent and not answered yet, oldest first. */
  private readonly outstanding: number[] = [];
  private lastPing = Number.NEGATIVE_INFINITY;
  private estimate: number | null = null;
  private bestRtt: number | null = null;

  constructor(tuning: typeof FRAMES_SYNC_TUNING = FRAMES_SYNC_TUNING) {
    this.tuning = tuning;
  }

  /** Sender clock minus this clock, ms; null until the first pong. */
  get offset(): number | null {
    return this.estimate;
  }

  /** The lowest round trip in the window, ms; null until the first pong. */
  get rtt(): number | null {
    return this.bestRtt;
  }

  /** A sender capture time on this page's clock; null while the offset is unknown. */
  toLocal(capture: number): number | null {
    return this.estimate === null ? null : capture - this.estimate;
  }

  /**
   * The ping to send now, or null when the last one was sent less than the
   * ping interval ago. The owner calls this from its timer.
   */
  ping(now: number): string | null {
    if (now - this.lastPing < this.tuning.clockPingIntervalMs) return null;
    this.lastPing = now;
    this.outstanding.push(now);
    while (this.outstanding.length > this.tuning.clockMaxOutstanding) this.outstanding.shift();
    return framesControlText({ t: "ping", a: now });
  }

  /** The ping made at `now` could not be sent: forget it, so the next call tries again. */
  unsent(now: number): void {
    const index = this.outstanding.indexOf(now);
    if (index >= 0) this.outstanding.splice(index, 1);
    if (this.lastPing === now) this.lastPing = Number.NEGATIVE_INFINITY;
  }

  /** A pong from the sender. False when it answers no ping of ours or is out of bounds. */
  pong(a: number, b: number, now: number): boolean {
    const index = this.outstanding.indexOf(a);
    if (index < 0) return false;
    this.outstanding.splice(index, 1);
    const rtt = now - a;
    if (!(rtt >= 0) || rtt > this.tuning.clockMaxRttMs || !Number.isFinite(b)) return false;
    this.samples.push({ at: now, rtt, offset: b - (a + now) / 2 });
    this.recompute(now);
    return true;
  }

  /** Drop samples older than the window. The estimate keeps its last value. */
  expire(now: number): void {
    const before = this.samples.length;
    this.samples = this.samples.filter((sample) => now - sample.at <= this.tuning.clockWindowMs);
    if (this.samples.length !== before && this.samples.length > 0) this.recompute(now);
  }

  private recompute(now: number): void {
    this.samples = this.samples.filter((sample) => now - sample.at <= this.tuning.clockWindowMs);
    const best = [...this.samples]
      .sort((x, y) => x.rtt - y.rtt)
      .slice(0, this.tuning.clockBestSamples);
    if (best.length === 0) return;
    this.bestRtt = best[0]!.rtt;
    const offsets = best.map((sample) => sample.offset).sort((x, y) => x - y);
    const middle = offsets.length >> 1;
    this.estimate =
      offsets.length % 2 === 1 ? offsets[middle]! : (offsets[middle - 1]! + offsets[middle]!) / 2;
  }
}
