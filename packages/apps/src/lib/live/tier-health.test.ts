import { beforeEach, describe, expect, it } from "vitest";
import {
  recordBackupPollRunning,
  recordTierEvent,
  resetTierCounters,
} from "@/lib/jmap-client/push/tier-counters";
import { formatTierHealthLines, readTierHealth } from "./tier-health";

const NOW = 1_000_000_000;
const base = { now: NOW, meshLinked: false, pushConnected: true, leading: true, tabVisible: true };

beforeEach(() => resetTierCounters());

describe("readTierHealth", () => {
  it("marks each tier healthy from what the browser knows", () => {
    const health = readTierHealth({ ...base, meshLinked: true });
    expect(health.tiers.map((row) => row.healthy)).toEqual([true, true, true]);
  });

  it("reports tier 2 as covering while the doorbell is down and a poll runs", () => {
    recordBackupPollRunning(1);
    const health = readTierHealth({ ...base, pushConnected: false });
    expect(health.tiers[1]?.healthy).toBe(false);
    expect(health.tiers[2]).toMatchObject({ healthy: true });
    expect(health.tiers[2]?.state).toContain("1 running");
  });

  it("reports tier 2 unhealthy when the doorbell is down and nothing polls", () => {
    const health = readTierHealth({ ...base, pushConnected: false });
    expect(health.tiers[2]?.healthy).toBe(false);
  });

  it("counts recent events and totals, and drops old ones from the window", () => {
    recordTierEvent("streamDelivery", NOW - 20 * 60_000);
    recordTierEvent("streamDelivery", NOW - 5_000);
    recordTierEvent("meshWake", NOW - 1_000);
    const health = readTierHealth(base);
    expect(health.tiers[1]?.counters["state changes"]).toEqual({
      total: 2,
      recent: 1,
      lastAt: NOW - 5_000,
    });
    expect(health.tiers[0]?.counters["check-now wakes"]?.recent).toBe(1);
  });

  it("never lets the running poll count go below zero", () => {
    recordBackupPollRunning(-1);
    expect(readTierHealth({ ...base, pushConnected: false }).tiers[2]?.healthy).toBe(false);
  });
});

describe("formatTierHealthLines", () => {
  it("writes the tab state, one line per tier and its counters", () => {
    recordTierEvent("streamDelivery", NOW - 5_000);
    const lines = formatTierHealthLines(readTierHealth({ ...base, tabVisible: false }));
    expect(lines[0]).toBe("Live updates: tab hidden, holds the push stream");
    expect(lines).toContain("Tier 1 Doorbell (push stream): healthy, answering");
    expect(lines).toContain("  state changes: 1 in the last 10 min, 1 since load, last 5 s ago");
    expect(lines.some((line) => line.startsWith("Tier 0 ") && line.includes("latency only"))).toBe(
      true,
    );
  });
});
