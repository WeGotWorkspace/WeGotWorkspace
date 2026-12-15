/**
 * Who gets relay capacity first (#2816). A relay serves one sender at a time,
 * so when every relay is taken, the sender that needs one most must be able
 * to get one. Each sender announces its priority to every remote; a relay
 * that serves a sender of lower priority gives way when a higher one asks.
 *
 * The order, highest first:
 * 1. the current speaker or a featured (pinned) sender;
 * 2. a sender that cannot fan out itself: a phone or coarse-pointer device, a
 *    sender whose budget is too low for direct video to everyone, or one
 *    whose encoder reports it is CPU-limited;
 * 3. everyone else.
 * A speaking phone ranks above a speaking desktop, and a silent phone above a
 * silent desktop: the levels add up, so `p` runs 0–3.
 *
 * Pure apart from the clock reading the caller passes, so the rules are
 * tested without a call. Shared by any app that runs a relay tree.
 */

export type RelayPriority = 0 | 1 | 2 | 3;

export const RELAY_PRIORITY_MAX: RelayPriority = 3;

export const RELAY_PRIORITY_TUNING = {
  /**
   * A priority goes up at once, but down only after the lower value has held
   * this long: a short pause in speech does not hand the relays to someone
   * else and back.
   */
  holdMs: 5000,
  /**
   * A relay that took a sender keeps it at least this long before it gives
   * way again, so two senders whose priorities cross cannot pull it back and
   * forth.
   */
  yieldHoldMs: 5000,
  /**
   * The sender speaks while its microphone's mean level (RMS of the samples,
   * 0–1) over the last tick is at least this. Same scale as the WebRTC
   * `audioLevel` stat; room hiss stays well below it.
   */
  speakingRms: 0.02,
} as const;

export type RelayPriorityInput = {
  /** This sender speaks now. */
  speaking: boolean;
  /** At least one viewer features (pins or spotlights) this sender. */
  featured: boolean;
  /** A phone or coarse-pointer device: it cannot relay, and fans out poorly. */
  weakDevice: boolean;
  /** The budget is below what direct video to every shown viewer costs. */
  lowBudget: boolean;
  /** The sender's own encoder reports `qualityLimitationReason` "cpu". */
  cpuLimited: boolean;
};

/** The priority this sender has right now, before the hold. */
export function relayPriority(input: RelayPriorityInput): RelayPriority {
  const lead = input.speaking || input.featured ? 2 : 0;
  const weak = input.weakDevice || input.lowBudget || input.cpuLimited ? 1 : 0;
  return (lead + weak) as RelayPriority;
}

/** A priority on the wire is an integer 0–3; anything else is not a priority. */
export function isRelayPriority(value: unknown): value is RelayPriority {
  return (
    Number.isInteger(value) && (value as number) >= 0 && (value as number) <= RELAY_PRIORITY_MAX
  );
}

/**
 * The priority a sender announces: up at once, down only after the lower
 * value held for `holdMs`. The caller feeds it every tick.
 */
export class RelayPriorityHold {
  private value: RelayPriority = 0;
  /** Since when the raw priority has stayed below the announced one, or null. */
  private lowerSince: number | null = null;

  constructor(private readonly holdMs: number = RELAY_PRIORITY_TUNING.holdMs) {}

  current(): RelayPriority {
    return this.value;
  }

  /** Feed the raw priority at `now`; returns the priority to announce. */
  update(raw: RelayPriority, now: number): RelayPriority {
    if (raw >= this.value) {
      this.value = raw;
      this.lowerSince = null;
      return this.value;
    }
    if (this.lowerSince === null) this.lowerSince = now;
    if (now - this.lowerSince >= this.holdMs) {
      this.value = raw;
      this.lowerSince = null;
    }
    return this.value;
  }

  reset(): void {
    this.value = 0;
    this.lowerSince = null;
  }
}

/**
 * Whether a relay that serves `current` gives way to `asking`: only to a
 * strictly higher priority, and not within `yieldHoldMs` of taking `current`.
 * Equal priorities never take a relay from each other, so two speakers keep
 * the relays they have.
 */
export function relayMayYield(args: {
  current: RelayPriority;
  asking: RelayPriority;
  /** When the relay started serving `current`. */
  since: number;
  now: number;
  yieldHoldMs?: number;
}): boolean {
  if (args.asking <= args.current) return false;
  const hold = args.yieldHoldMs ?? RELAY_PRIORITY_TUNING.yieldHoldMs;
  return args.now - args.since >= hold;
}

/**
 * Mean RMS over a stretch of microphone samples, from two readings of the
 * `media-source` stats `totalAudioEnergy` (sum of level² × duration) and
 * `totalSamplesDuration`. Null when the stretch is empty or went backwards.
 */
export function relayMicRms(
  before: { energy: number; duration: number },
  after: { energy: number; duration: number },
): number | null {
  const duration = after.duration - before.duration;
  const energy = after.energy - before.energy;
  if (!(duration > 0) || energy < 0) return null;
  return Math.sqrt(energy / duration);
}
