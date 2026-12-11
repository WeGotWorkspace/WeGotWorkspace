import type { FramesLinkChannel, FramesLinkChannels } from "@/lib/rtc/frames/frames-link";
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
 *   turns it off and sends what waited. No timer runs while nothing waits:
 *   one timeout is armed for the moment the next message fits.
 * - `cut(ms)` makes every outgoing link drop every message for `ms`, new ones
 *   and ones still waiting in a rate limit, like a relay that stops passing
 *   frames on; the links do not notice, so the receivers' own recovery has
 *   to bring the picture back.
 *
 * With no `peer`, a setting applies to every link, and to links made later.
 */

/** A shaped link waits at least this long between two sends of what waited. */
const MIN_WAIT_MS = 10;
/** A shaped link never bursts more than this; an idle one starts with it. */
const MAX_CREDIT_BYTES = 32 * 1024;

export type FramesFaultTimers = {
  setTimeout: (run: () => void, ms: number) => unknown;
  clearTimeout: (id: unknown) => void;
  now: () => number;
};

const GLOBAL_TIMERS: FramesFaultTimers = {
  setTimeout: (run, ms) => globalThis.setTimeout(run, ms),
  clearTimeout: (id) => globalThis.clearTimeout(id as ReturnType<typeof setTimeout>),
  now: () => performance.now(),
};

type Queued = { channel: FramesSendChannel; data: ArrayBuffer };

/** Faults of one outgoing link (one peer), shared by its channels. */
export class FramesLinkFaults {
  loss = 0;
  private kbps = 0;
  private readonly queue: Queued[] = [];
  private readonly queuedBytes = new Map<FramesSendChannel, number>();
  private credit = 0;
  private creditAt = 0;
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
    const was = this.kbps;
    this.kbps = kbps && kbps > 0 ? kbps : 0;
    if (this.kbps > 0) {
      if (was === 0) {
        this.credit = MAX_CREDIT_BYTES;
        this.creditAt = this.timers.now();
      }
      this.drain();
      return;
    }
    this.stopTimer();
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
    this.drain();
  }

  /** Bytes per ms at the set rate. */
  private get bytesPerMs(): number {
    return (this.kbps * 1000) / 8 / 1000;
  }

  /** Send what fits the bucket now, then arm one timeout for the next message, if any. */
  private drain(): void {
    this.stopTimer();
    const now = this.timers.now();
    this.credit = Math.min(this.credit + (now - this.creditAt) * this.bytesPerMs, MAX_CREDIT_BYTES);
    this.creditAt = now;
    while (this.queue.length > 0) {
      if (this.isCut()) {
        this.dropOne();
        continue;
      }
      const size = (this.queue[0] as Queued).data.byteLength;
      if (size > this.credit) break;
      this.credit -= size;
      this.flushOne();
    }
    const head = this.queue[0];
    if (!head) return;
    const wait = (head.data.byteLength - this.credit) / this.bytesPerMs;
    this.timer = this.timers.setTimeout(
      () => {
        this.timer = null;
        this.drain();
      },
      Math.max(MIN_WAIT_MS, Math.ceil(wait)),
    );
  }

  private dropOne(): void {
    if (this.takeOne()) this.dropped += 1;
  }

  /** The oldest waiting message, no longer counted as waiting. */
  private takeOne(): Queued | undefined {
    const item = this.queue.shift();
    if (!item) return undefined;
    const left = (this.queuedBytes.get(item.channel) ?? 0) - item.data.byteLength;
    this.queuedBytes.set(item.channel, Math.max(0, left));
    return item;
  }

  private flushOne(): void {
    const item = this.takeOne();
    if (!item || item.channel.readyState !== "open") return;
    try {
      item.channel.send(item.data);
    } catch {
      // A channel that closed meanwhile: the message is lost, as on a real link.
    }
  }

  private stopTimer(): void {
    if (this.timer !== null) this.timers.clearTimeout(this.timer);
    this.timer = null;
  }
}

/** One setting of the hooks, as `forward` passes it on (#2807). */
export type FramesFaultsCall =
  | { op: "loss"; share: number; peer?: string }
  | { op: "rate"; kbps: number | null; peer?: string }
  | { op: "cut"; ms: number };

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
  /** Where the frame channels live in the codec worker (#2807): its own hooks there. */
  private readonly forwards: ((call: FramesFaultsCall) => void)[] = [];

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

  /**
   * Pass every setting on to `to` as well, starting with the ones for every
   * link: the codec worker's own hooks shape the channels it holds (#2807).
   */
  forward(to: (call: FramesFaultsCall) => void): void {
    this.forwards.push(to);
    if (this.allLoss > 0) to({ op: "loss", share: this.allLoss });
    if (this.allRate) to({ op: "rate", kbps: this.allRate });
  }

  /** The link to `peer` is gone. */
  drop(peer: string): void {
    this.links.get(peer)?.close();
    this.links.delete(peer);
  }

  setLoss(share: number, peer?: string): void {
    const loss = Number.isFinite(share) ? Math.min(1, Math.max(0, share)) : 0;
    for (const to of this.forwards) to({ op: "loss", share: loss, peer });
    if (peer) {
      this.link(peer).loss = loss;
      return;
    }
    this.allLoss = loss;
    for (const faults of this.links.values()) faults.loss = loss;
  }

  setRate(kbps: number | null, peer?: string): void {
    for (const to of this.forwards) to({ op: "rate", kbps, peer });
    if (peer) {
      this.link(peer).setRate(kbps);
      return;
    }
    this.allRate = kbps && kbps > 0 ? kbps : null;
    for (const faults of this.links.values()) faults.setRate(kbps);
  }

  /** Drop everything on every outgoing link for `ms`. */
  cut(ms: number): void {
    for (const to of this.forwards) to({ op: "cut", ms });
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

/**
 * A link's channels with `vkey` (reliable) and `vdelta` (unreliable) sending
 * through `faults`; reading and `vctl` stay as they are.
 */
export function framesFaultyLink(
  faults: FramesLinkFaults,
  channels: FramesLinkChannels,
): FramesLinkChannels {
  const wrap = (channel: FramesLinkChannel, reliable: boolean): FramesLinkChannel => {
    const shaped = faults.wrap(channel, { reliable });
    return {
      get readyState() {
        return shaped.readyState;
      },
      get bufferedAmount() {
        return shaped.bufferedAmount;
      },
      send: (data: ArrayBuffer) => shaped.send(data),
      addEventListener: channel.addEventListener.bind(channel),
      removeEventListener: channel.removeEventListener.bind(channel),
    };
  };
  return {
    key: wrap(channels.key, true),
    delta: wrap(channels.delta, false),
    control: channels.control,
  };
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
