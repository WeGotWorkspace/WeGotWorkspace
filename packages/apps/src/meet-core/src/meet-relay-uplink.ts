import { linkConnected, type MeetRelayTreeHost } from "@/meet-core/src/meet-relay-host";
import { MEET_RELAY_TUNING } from "@/meet-core/src/meet-relay-plan";

type UplinkHost = Pick<MeetRelayTreeHost, "clock" | "fixedBudgetBps" | "peerIds" | "pc" | "stats">;

/** The median of the samples' bps; null when there are none. */
function medianBps(samples: readonly { bps: number }[]): number | null {
  const values = samples.map((sample) => sample.bps).sort((a, b) => a - b);
  if (values.length === 0) return null;
  const mid = Math.floor(values.length / 2);
  return values.length % 2
    ? (values[mid] as number)
    : ((values[mid - 1] as number) + (values[mid] as number)) / 2;
}

/**
 * The relay tree's outgoing budget (#2562, #2839, #2961), sampled once per
 * tick from the links' own estimates (`availableOutgoingBitrate`), or from
 * what the tab sends where the browser has none (Firefox). A fixed budget
 * (dev hook) replaces every reading.
 */
export class MeetRelayUplink {
  private budget: { at: number; bps: number; est: boolean }[] = [];
  private budgetSince: number | null = null;
  /** A weak device's whole uplink (#2961): per tick, the sum of its links' own estimates. */
  private uplink: { at: number; bps: number }[] = [];
  /** Last `bytesSent` per connection, for the send-rate fallback. */
  private sentBytes = new WeakMap<RTCPeerConnection, { at: number; bytes: number }>();

  constructor(private readonly host: UplinkHost) {}

  /** One tick's readings. `treeRuns`: a tree paused direct video, so the send rate says little. */
  async sample(treeRuns: boolean): Promise<void> {
    if (this.host.fixedBudgetBps() !== null) return;
    const now = this.host.clock.now();
    let sampled = false;
    let sentBps = 0;
    let estimatedBps = 0;
    for (const id of this.host.peerIds()) {
      const pc = this.host.pc(id);
      if (!linkConnected(pc)) continue;
      const link = pc as RTCPeerConnection;
      const bps = await this.statOrNull(() => this.host.stats.outgoingBitrate(link));
      if (bps === null) {
        sentBps += await this.sentRate(link, now);
        continue;
      }
      this.budget.push({ at: now, bps, est: true });
      estimatedBps += bps;
      sampled = true;
    }
    // A link without an estimate counts with what it sends now.
    if (sampled) this.uplink.push({ at: now, bps: estimatedBps + sentBps });
    this.uplink = this.uplink.filter(
      (sample) => now - sample.at <= MEET_RELAY_TUNING.budgetWindowMs,
    );
    // No estimate from the browser (Firefox): what this tab sends now is a
    // lower bound on its uplink. Once a tree runs, the paused direct video
    // lowers that rate, so the window stays frozen at what it showed before,
    // also on a tick with no new bytes. The trade-off: while frozen, the budget
    // cannot see the uplink get worse; relay health and the encoder's own
    // limits are the signals then.
    if (!sampled && treeRuns) return;
    if (!sampled && sentBps > 0) {
      this.budget.push({ at: now, bps: sentBps, est: false });
      sampled = true;
    }
    if (sampled && this.budgetSince === null) this.budgetSince = now;
    this.budget = this.budget.filter(
      (sample) => now - sample.at <= MEET_RELAY_TUNING.budgetWindowMs,
    );
    // One tick without a sample keeps the window; it starts over only once it is empty.
    if (this.budget.length === 0) this.budgetSince = null;
  }

  /** The per-link median over the last 5 s, once samples have covered the whole window. */
  linkMedianBps(): number | null {
    const fixed = this.host.fixedBudgetBps();
    if (fixed !== null) return fixed;
    const now = this.host.clock.now();
    if (this.budgetSince === null || now - this.budgetSince < MEET_RELAY_TUNING.budgetWindowMs) {
      return null;
    }
    return medianBps(this.budget);
  }

  /**
   * A weak device's direct send budget (#2961): the median over the window of
   * the per-tick sum of its links' own estimates. Each link's estimate only
   * sees that link: one carrying 150–500 kbps estimates about 1 Mbps, so the
   * per-link median held a phone to one link's worth of its uplink (the
   * Galaxy A06 at 0.8–0.95 Mbps, where it sends 4.5 Mbps of RTP to nine).
   * The sum grows as each link's congestion control does, only while its
   * delay and loss stay flat, and drops with them. Null until the budget
   * window is full, like `linkMedianBps`.
   */
  totalBps(): number | null {
    const fixed = this.host.fixedBudgetBps();
    if (fixed !== null) return fixed;
    if (this.linkMedianBps() === null) return null;
    return medianBps(this.uplink);
  }

  /** The links' estimates are still warming up (#2961): see `budgetWarmUpMs`. */
  warmingUp(): boolean {
    if (this.host.fixedBudgetBps() !== null) return false;
    return (
      this.budgetSince === null ||
      this.host.clock.now() - this.budgetSince < MEET_RELAY_TUNING.budgetWarmUpMs
    );
  }

  /**
   * Whether the budget is a real limit: a fixed budget or the browser's own
   * estimate. The sent-rate fallback only shows what the tab sends now, so
   * holding to it would ratchet the send down and never back up.
   */
  isLimit(): boolean {
    if (this.host.fixedBudgetBps() !== null) return true;
    const last = this.budget[this.budget.length - 1];
    return last?.est === true;
  }

  /** Bits per second sent on `pc` since the last sample; 0 on the first or after a reset. */
  private async sentRate(pc: RTCPeerConnection, now: number): Promise<number> {
    const bytes = await this.statOrNull(() => this.host.stats.bytesSent(pc));
    if (bytes === null) return 0;
    const last = this.sentBytes.get(pc);
    this.sentBytes.set(pc, { at: now, bytes });
    if (!last || now <= last.at || bytes < last.bytes) return 0;
    return ((bytes - last.bytes) * 8 * 1000) / (now - last.at);
  }

  private async statOrNull(read: () => Promise<number | null>): Promise<number | null> {
    try {
      return await read();
    } catch {
      return null;
    }
  }
}
