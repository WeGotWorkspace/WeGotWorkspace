import type { FramesSendChannel } from "@/lib/rtc/frames/frames-link-out";

/**
 * Test hooks for the recovery e2e (#2635), as in spike #2567: `setLoss`,
 * `setRate` and `cut` on this client's outgoing frame links. Development
 * builds only: `framesDevFaultHooks()` returns null in every other build, and
 * the carrier then uses its channels as they are.
 *
 * - `setLoss(share, peer?)` drops that share of the messages on unreliable
 *   channels (`vdelta`); reliable channels never lose, they only wait.
 * - `setRate(kbps, peer?)` sends through a token bucket at that rate; what
 *   waits counts in `bufferedAmount`, so pacing sees a slow link. 0 or null
 *   turns it off and sends what waited.
 * - `cut(ms)` makes every outgoing link drop everything for `ms`, like a
 *   relay that stops passing frames on; the links do not notice, so the
 *   receivers' own recovery has to bring the picture back.
 *
 * With no `peer`, a setting applies to every link, and to links made later.
 */

const TICK_MS = 10;
/** A shaped link never bursts more than this. */
const MAX_CREDIT_BYTES = 32 * 1024;

export type FramesFaultTimers = {
  setInterval: (run: () => void, ms: number) => unknown;
  clearInterval: (id: unknown) => void;
  setTimeout: (run: () => void, ms: number) => unknown;
};

const GLOBAL_TIMERS: FramesFaultTimers = {
  setInterval: (run, ms) => globalThis.setInterval(run, ms),
  clearInterval: (id) => globalThis.clearInterval(id as ReturnType<typeof setInterval>),
  setTimeout: (run, ms) => globalThis.setTimeout(run, ms),
};

type Queued = { channel: FramesSendChannel; data: ArrayBuffer };

/** Faults of one outgoing link (one peer), shared by its channels. */
export class FramesLinkFaults {
  loss = 0;
  private kbps = 0;
  private readonly queue: Queued[] = [];
  private readonly queuedBytes = new Map<FramesSendChannel, number>();
  private credit = 0;
  private timer: unknown = null;
  /** Messages dropped by loss or cut. */
  dropped = 0;

  constructor(
    private readonly isCut: () => boolean,
    private readonly random: () => number,
    private readonly timers: FramesFaultTimers,
  ) {}

  /** A channel of this link that obeys its faults. */
  wrap(channel: FramesSendChannel, options: { reliable: boolean }): FramesSendChannel {
    const waiting = () => this.queuedBytes.get(channel) ?? 0;
    const send = (data: ArrayBuffer) => this.send(channel, data, options.reliable);
    return {
      get readyState() {
        return channel.readyState;
      },
      get bufferedAmount() {
        return channel.bufferedAmount + waiting();
      },
      send,
    };
  }

  setRate(kbps: number | null): void {
    this.kbps = kbps && kbps > 0 ? kbps : 0;
    if (this.kbps > 0) {
      this.timer ??= this.timers.setInterval(() => this.drain(), TICK_MS);
      return;
    }
    this.stopTimer();
    this.credit = 0;
    while (this.queue.length > 0) this.flushOne();
  }

  /** Stop the shaping timer; what waits is dropped. */
  close(): void {
    this.stopTimer();
    this.queue.length = 0;
    this.queuedBytes.clear();
  }

  private send(channel: FramesSendChannel, data: ArrayBuffer, reliable: boolean): void {
    if (this.isCut() || (!reliable && this.loss > 0 && this.random() < this.loss)) {
      this.dropped += 1;
      return;
    }
    if (this.kbps === 0) {
      channel.send(data);
      return;
    }
    this.queue.push({ channel, data });
    this.queuedBytes.set(channel, (this.queuedBytes.get(channel) ?? 0) + data.byteLength);
  }

  private drain(): void {
    this.credit = Math.min(this.credit + (this.kbps * 1000 * TICK_MS) / 8 / 1000, MAX_CREDIT_BYTES);
    while (this.queue.length > 0 && (this.queue[0] as Queued).data.byteLength <= this.credit) {
      this.credit -= (this.queue[0] as Queued).data.byteLength;
      this.flushOne();
    }
  }

  private flushOne(): void {
    const item = this.queue.shift();
    if (!item) return;
    const left = (this.queuedBytes.get(item.channel) ?? 0) - item.data.byteLength;
    this.queuedBytes.set(item.channel, Math.max(0, left));
    if (item.channel.readyState !== "open") return;
    try {
      item.channel.send(item.data);
    } catch {
      // A channel that closed meanwhile: the message is lost, as on a real link.
    }
  }

  private stopTimer(): void {
    if (this.timer !== null) this.timers.clearInterval(this.timer);
    this.timer = null;
  }
}

export type FramesFaultHooksOptions = {
  random?: () => number;
  timers?: FramesFaultTimers;
};

/** Every outgoing link's faults on this client, by peer id. */
export class FramesFaultHooks {
  private readonly links = new Map<string, FramesLinkFaults>();
  private readonly random: () => number;
  private readonly timers: FramesFaultTimers;
  private cutting = false;
  private cutToken = 0;
  /** Settings for every link, also later ones. */
  private allLoss = 0;
  private allRate: number | null = null;

  constructor(options: FramesFaultHooksOptions = {}) {
    this.random = options.random ?? Math.random;
    this.timers = options.timers ?? GLOBAL_TIMERS;
  }

  /** The faults of the link to `peer`; made on first use with the settings for every link. */
  link(peer: string): FramesLinkFaults {
    let faults = this.links.get(peer);
    if (!faults) {
      faults = new FramesLinkFaults(() => this.cutting, this.random, this.timers);
      faults.loss = this.allLoss;
      if (this.allRate) faults.setRate(this.allRate);
      this.links.set(peer, faults);
    }
    return faults;
  }

  /** The link to `peer` is gone. */
  drop(peer: string): void {
    this.links.get(peer)?.close();
    this.links.delete(peer);
  }

  setLoss(share: number, peer?: string): void {
    const loss = Number.isFinite(share) ? Math.min(1, Math.max(0, share)) : 0;
    if (peer) {
      this.link(peer).loss = loss;
      return;
    }
    this.allLoss = loss;
    for (const faults of this.links.values()) faults.loss = loss;
  }

  setRate(kbps: number | null, peer?: string): void {
    if (peer) {
      this.link(peer).setRate(kbps);
      return;
    }
    this.allRate = kbps && kbps > 0 ? kbps : null;
    for (const faults of this.links.values()) faults.setRate(kbps);
  }

  /** Drop everything on every outgoing link for `ms`. */
  cut(ms: number): void {
    const token = ++this.cutToken;
    this.cutting = true;
    this.timers.setTimeout(
      () => {
        if (token === this.cutToken) this.cutting = false;
      },
      Math.max(0, ms),
    );
  }

  get cutActive(): boolean {
    return this.cutting;
  }
}

let devHooks: FramesFaultHooks | null = null;

/**
 * The hooks of this page in a development build, also on
 * `globalThis.__wgwFramesFaults` for the e2e; null in every other build.
 */
export function framesDevFaultHooks(dev: boolean = import.meta.env.DEV): FramesFaultHooks | null {
  if (!dev) return null;
  if (!devHooks) {
    devHooks = new FramesFaultHooks();
    (globalThis as { __wgwFramesFaults?: FramesFaultHooks }).__wgwFramesFaults = devHooks;
  }
  return devHooks;
}
