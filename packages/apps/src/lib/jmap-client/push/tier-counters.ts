/**
 * Counters of the three live tiers, kept in memory per tab for "Copy
 * diagnostics" (#2590, Epic #2525). Tier 0 is the mesh `check-now` wake, tier 1
 * the doorbell (push stream), tier 2 the backup poll that runs while the
 * doorbell is down. A counter is a short list of timestamps, so the text can
 * say "in the last 10 minutes" without a timer. Nothing here leaves the device.
 */

export type TierEvent =
  /** A peer's `check-now` woke this tab's stream (counted in the tab that holds the stream). */
  | "meshWake"
  /** A StateChange arrived from the server (every tab hears it). */
  | "streamDelivery"
  /** The stream turned healthy. */
  | "streamUp"
  /** The stream turned unhealthy (two failed rounds in a row, 429, offline). */
  | "streamDown"
  /** A backup poll round ran. */
  | "backupPollTick";

/** Most timestamps kept per event; older ones fall off. */
const KEEP = 200;

const log = new Map<TierEvent, number[]>();
const totals = new Map<TierEvent, number>();
let backupPollsRunning = 0;

export function recordTierEvent(event: TierEvent, now: number = Date.now()): void {
  const list = log.get(event) ?? [];
  list.push(now);
  if (list.length > KEEP) list.shift();
  log.set(event, list);
  totals.set(event, (totals.get(event) ?? 0) + 1);
}

/** A backup poll started or stopped (`delta` +1 or -1); the diagnostics say how many run now. */
export function recordBackupPollRunning(delta: 1 | -1): void {
  backupPollsRunning = Math.max(0, backupPollsRunning + delta);
}

export type TierEventSummary = {
  /** Events since this tab loaded. */
  total: number;
  /** Events in the last `windowMs`. */
  recent: number;
  /** Epoch ms of the latest event, or null. */
  lastAt: number | null;
};

export function summarizeTierEvent(
  event: TierEvent,
  windowMs: number,
  now: number = Date.now(),
): TierEventSummary {
  const list = log.get(event) ?? [];
  return {
    total: totals.get(event) ?? 0,
    recent: list.filter((at) => now - at <= windowMs).length,
    lastAt: list.length > 0 ? (list[list.length - 1] ?? null) : null,
  };
}

export function backupPollsRunningNow(): number {
  return backupPollsRunning;
}

/** Test helper. */
export function resetTierCounters(): void {
  log.clear();
  totals.clear();
  backupPollsRunning = 0;
}
