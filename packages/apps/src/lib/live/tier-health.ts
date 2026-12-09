import {
  backupPollsRunningNow,
  summarizeTierEvent,
  type TierEvent,
  type TierEventSummary,
} from "@/lib/jmap-client/push/tier-counters";

/** The window "recent" counters look back over. */
export const TIER_HEALTH_WINDOW_MS = 10 * 60_000;

export type TierHealthRow = {
  tier: 0 | 1 | 2;
  name: string;
  healthy: boolean;
  /** One plain sentence on why. */
  state: string;
  /** Counter name to its summary, newest facts only. */
  counters: Record<string, TierEventSummary>;
};

/** What the browser knows right now; passed in so the object is a pure function. */
export type TierHealthInput = {
  now: number;
  /** An open data channel to a peer of another user (tier 0). */
  meshLinked: boolean;
  /** The push stream answered in the last two rounds (tier 1). */
  pushConnected: boolean;
  /** This tab holds the browser's push stream. */
  leading: boolean;
  tabVisible: boolean;
};

export type TierHealth = {
  at: number;
  tabVisible: boolean;
  leading: boolean;
  tiers: TierHealthRow[];
};

function counters(now: number, names: Record<string, TierEvent>): Record<string, TierEventSummary> {
  const out: Record<string, TierEventSummary> = {};
  for (const [label, event] of Object.entries(names)) {
    out[label] = summarizeTierEvent(event, TIER_HEALTH_WINDOW_MS, now);
  }
  return out;
}

/**
 * Per tier healthy or unhealthy, with recent counters (#2590). Tier 0 is a
 * shortcut, so "unhealthy" there costs latency only. Tier 2 is healthy while
 * the doorbell works (it stands by) or while it runs because the doorbell is
 * down; it is unhealthy when the doorbell is down and no backup poll runs,
 * because then nothing would notice a change.
 */
export function readTierHealth(input: TierHealthInput): TierHealth {
  const { now, meshLinked, pushConnected } = input;
  const polls = backupPollsRunningNow();
  return {
    at: now,
    tabVisible: input.tabVisible,
    leading: input.leading,
    tiers: [
      {
        tier: 0,
        name: "RTC wake (presence mesh)",
        healthy: meshLinked,
        state: meshLinked
          ? "linked to a peer of another user"
          : "no open channel to a peer of another user (latency only)",
        counters: counters(now, { "check-now wakes": "meshWake" }),
      },
      {
        tier: 1,
        name: "Doorbell (push stream)",
        healthy: pushConnected,
        state: pushConnected
          ? "answering"
          : input.leading
            ? "down: it failed twice in a row, was rate limited or the browser is offline"
            : "not answering from this tab (it holds no stream, or none answered yet)",
        counters: counters(now, {
          "state changes": "streamDelivery",
          "turned healthy": "streamUp",
          "turned unhealthy": "streamDown",
        }),
      },
      {
        tier: 2,
        name: "Backup poll",
        healthy: pushConnected || polls > 0,
        state: pushConnected
          ? "standing by (the doorbell works)"
          : polls > 0
            ? `covering for the doorbell, ${polls} running`
            : "the doorbell is down and no backup poll runs",
        counters: counters(now, { "poll rounds": "backupPollTick" }),
      },
    ],
  };
}

function ago(at: number | null, now: number): string {
  if (at === null) return "never";
  const seconds = Math.max(0, Math.round((now - at) / 1000));
  return seconds < 90 ? `${seconds} s ago` : `${Math.round(seconds / 60)} min ago`;
}

/** The "Live updates" block of Copy diagnostics: plain text, one line per tier plus its counters. */
export function formatTierHealthLines(health: TierHealth): string[] {
  const minutes = TIER_HEALTH_WINDOW_MS / 60_000;
  const lines = [
    `Live updates: tab ${health.tabVisible ? "visible" : "hidden"}, ${
      health.leading ? "holds the push stream" : "does not hold the push stream"
    }`,
  ];
  for (const row of health.tiers) {
    lines.push(
      `Tier ${row.tier} ${row.name}: ${row.healthy ? "healthy" : "UNHEALTHY"}, ${row.state}`,
    );
    for (const [label, summary] of Object.entries(row.counters)) {
      lines.push(
        `  ${label}: ${summary.recent} in the last ${minutes} min, ${summary.total} since load, last ${ago(summary.lastAt, health.at)}`,
      );
    }
  }
  return lines;
}
