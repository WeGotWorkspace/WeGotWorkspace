import { ForwardBudget } from "@/lib/rtc/session/forward-budget";
import {
  fwdDeliverFrame,
  fwdNackFrame,
  fwdTooLarge,
  type FwdFrame,
  type FwdNackReason,
  type FwdSendFrame,
} from "@/lib/rtc/session/forward-frame";

/** A sponsor holds frames for a peer it is still connecting to at most this long. */
export const FWD_HOLD_MS = 2_500;

/** Held frames per target and in all. */
export const FWD_HOLD_PER_TARGET = 16;
export const FWD_HOLD_TOTAL = 64;

/** What the sponsor side needs from its mesh. */
export type ForwardRelayHost = {
  /** `id` is on this tab's server roster. */
  onRoster: (id: string) => boolean;
  /** This tab holds an open mesh channel to `id`. */
  open: (id: string) => boolean;
  /** This tab is still bringing a connection to `id` up. */
  connecting: (id: string) => boolean;
  /** Send a frame on the mesh channel to `id`. False when the channel is not open. */
  sendFrame: (id: string, frame: FwdFrame) => boolean;
  scheduleTimeout: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  cancelTimeout: (timer: ReturnType<typeof setTimeout>) => void;
  now: () => number;
  log: (event: string, details?: unknown) => void;
};

type Held = { from: string; frame: FwdSendFrame; timer: ReturnType<typeof setTimeout> };

/**
 * The sponsor side of forwarded signaling (#2546). It takes the sender from the
 * channel a `send` arrived on, never from the frame, spends the forward budget,
 * and passes the frame on unchanged as one `deliver` to `to`. A frame for a peer
 * it is still connecting to waits up to `FWD_HOLD_MS`. Anything it cannot
 * forward gets a `nack`, so the sender falls back to PHP at once.
 */
export class ForwardRelay {
  private readonly budget: ForwardBudget;

  private readonly held = new Map<string, Held[]>();

  private heldTotal = 0;

  constructor(private readonly host: ForwardRelayHost) {
    this.budget = new ForwardBudget(host.now);
  }

  /** A `send` arrived on the mesh channel of `from`. */
  handleSend(from: string, frame: FwdSendFrame): void {
    const { to } = frame;
    if (to === from || !this.host.onRoster(from) || !this.host.onRoster(to)) {
      this.nack(from, to, "no-route");
      return;
    }
    if (!this.budget.take(from)) {
      this.nack(from, to, "budget");
      return;
    }
    if (this.host.open(to)) {
      this.deliver(from, frame);
      return;
    }
    if (!this.host.connecting(to)) {
      this.nack(from, to, "no-route");
      return;
    }
    const queue = this.held.get(to) ?? [];
    if (queue.length >= FWD_HOLD_PER_TARGET || this.heldTotal >= FWD_HOLD_TOTAL) {
      this.nack(from, to, "budget");
      return;
    }
    const timer = this.host.scheduleTimeout(() => this.expire(to, timer), FWD_HOLD_MS);
    queue.push({ from, frame, timer });
    this.held.set(to, queue);
    this.heldTotal += 1;
  }

  /** The mesh channel to `id` opened: pass on what waited for it. */
  onChannelOpen(id: string): void {
    const queue = this.take(id);
    for (const item of queue) {
      if (this.host.open(id)) this.deliver(item.from, item.frame);
      else this.nack(item.from, id, "no-route");
    }
  }

  /** A peer left the roster: what waited for it goes back as a nack; its budget is forgotten. */
  onPeerGone(id: string): void {
    for (const item of this.take(id)) this.nack(item.from, id, "no-route");
    for (const [to, queue] of [...this.held]) {
      const kept = queue.filter((item) => item.from !== id);
      for (const item of queue) if (item.from === id) this.host.cancelTimeout(item.timer);
      this.heldTotal -= queue.length - kept.length;
      if (kept.length > 0) this.held.set(to, kept);
      else this.held.delete(to);
    }
    this.budget.forget(id);
  }

  /** Forget everyone no longer on the roster. */
  forgetGone(onRoster: ReadonlySet<string>): void {
    const known = new Set<string>();
    for (const [to, queue] of this.held) {
      known.add(to);
      for (const item of queue) known.add(item.from);
    }
    for (const id of known) if (!onRoster.has(id)) this.onPeerGone(id);
  }

  stop(): void {
    for (const queue of this.held.values()) {
      for (const item of queue) this.host.cancelTimeout(item.timer);
    }
    this.held.clear();
    this.heldTotal = 0;
  }

  private take(to: string): Held[] {
    const queue = this.held.get(to) ?? [];
    this.held.delete(to);
    this.heldTotal -= queue.length;
    for (const item of queue) this.host.cancelTimeout(item.timer);
    return queue;
  }

  private expire(to: string, timer: ReturnType<typeof setTimeout>): void {
    const queue = this.held.get(to);
    if (!queue) return;
    const index = queue.findIndex((item) => item.timer === timer);
    if (index < 0) return;
    const [item] = queue.splice(index, 1);
    this.heldTotal -= 1;
    if (queue.length === 0) this.held.delete(to);
    if (item) this.nack(item.from, to, "hold-timeout");
  }

  private deliver(from: string, frame: FwdSendFrame): void {
    const out = fwdDeliverFrame(from, frame);
    if (fwdTooLarge(JSON.stringify(out))) {
      this.nack(from, frame.to, "too-large");
      return;
    }
    if (!this.host.sendFrame(frame.to, out)) {
      this.nack(from, frame.to, "no-route");
      return;
    }
    this.host.log("fwd-relayed", { from, to: frame.to, type: frame.type });
  }

  private nack(from: string, to: string, reason: FwdNackReason): void {
    this.host.log("fwd-relay-refused", { from, to, reason });
    if (!this.budget.mayNack(from, to)) return;
    this.host.sendFrame(from, fwdNackFrame(to, reason));
  }
}
