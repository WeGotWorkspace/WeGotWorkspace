/**
 * The sponsor's forward budget (#2546, spec "Forward budget"): one `deliver` per
 * accepted `send`, at most 20 a second over all senders (bursts of 40) and 8 a
 * second from one sender (bursts of 16). A refused frame gets a `nack`, at most
 * one per sender and target a second, so a hostile peer cannot use a sponsor
 * as an amplifier.
 */

export const FWD_BUDGET_PER_S = 20;
export const FWD_BUDGET_BURST = 40;
export const FWD_SENDER_PER_S = 8;
export const FWD_SENDER_BURST = 16;
export const FWD_NACK_MIN_MS = 1_000;

/** The receiver side: forwarded frames applied per sponsor channel and second (#2541 limit). */
export const FWD_RECEIVE_PER_S = 100;

export class TokenBucket {
  private tokens: number;

  private at: number;

  constructor(
    private readonly perSecond: number,
    private readonly burst: number,
    now: number,
  ) {
    this.tokens = burst;
    this.at = now;
  }

  take(now: number): boolean {
    const elapsed = Math.max(0, now - this.at);
    this.at = now;
    this.tokens = Math.min(this.burst, this.tokens + (elapsed * this.perSecond) / 1000);
    if (this.tokens < 1) return false;
    this.tokens -= 1;
    return true;
  }
}

export class ForwardBudget {
  private readonly total: TokenBucket;

  private readonly senders = new Map<string, TokenBucket>();

  private readonly nacks = new Map<string, number>();

  constructor(private readonly now: () => number) {
    this.total = new TokenBucket(FWD_BUDGET_PER_S, FWD_BUDGET_BURST, now());
  }

  /** Spend one forward for `sender`. False: over the per-sender or the total budget. */
  take(sender: string): boolean {
    const now = this.now();
    let bucket = this.senders.get(sender);
    if (!bucket) {
      bucket = new TokenBucket(FWD_SENDER_PER_S, FWD_SENDER_BURST, now);
      this.senders.set(sender, bucket);
    }
    // The sender's own bucket first, so one flooding sender does not drain the total.
    return bucket.take(now) && this.total.take(now);
  }

  /** A nack for this sender and target may go out now (one a second). */
  mayNack(sender: string, to: string): boolean {
    const key = `${sender}\n${to}`;
    const now = this.now();
    const last = this.nacks.get(key);
    if (last !== undefined && now - last < FWD_NACK_MIN_MS) return false;
    this.nacks.set(key, now);
    return true;
  }

  /** A peer left: forget its buckets. */
  forget(peerId: string): void {
    this.senders.delete(peerId);
    for (const key of [...this.nacks.keys()]) {
      if (key.startsWith(`${peerId}\n`) || key.endsWith(`\n${peerId}`)) this.nacks.delete(key);
    }
  }
}
