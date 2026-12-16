import { describe, expect, it } from "vitest";
import {
  RELAY_PRIORITY_TUNING,
  RelayPriorityHold,
  isRelayPriority,
  relayMayYield,
  relayMicRms,
  relayPriority,
} from "@/lib/rtc/session/relay-priority";

const QUIET = {
  speaking: false,
  featured: false,
  weakDevice: false,
  lowBudget: false,
  cpuLimited: false,
};

describe("relayPriority (#2816)", () => {
  it("ranks speaker or featured first, then a sender that cannot fan out, then everyone else", () => {
    expect(relayPriority(QUIET)).toBe(0);
    expect(relayPriority({ ...QUIET, weakDevice: true })).toBe(1);
    expect(relayPriority({ ...QUIET, lowBudget: true })).toBe(1);
    expect(relayPriority({ ...QUIET, cpuLimited: true })).toBe(1);
    expect(relayPriority({ ...QUIET, speaking: true })).toBe(2);
    expect(relayPriority({ ...QUIET, featured: true })).toBe(2);
    // A speaking phone ranks above a speaking desktop.
    expect(relayPriority({ ...QUIET, speaking: true, weakDevice: true })).toBe(3);
    expect(relayPriority({ ...QUIET, speaking: true, featured: true })).toBe(2);
  });

  it("accepts only integers 0-3 as a priority", () => {
    expect([0, 1, 2, 3].every(isRelayPriority)).toBe(true);
    expect([-1, 4, 0.5, "1", null].some(isRelayPriority)).toBe(false);
  });
});

describe("RelayPriorityHold", () => {
  it("goes up at once and down only after the lower value held for holdMs", () => {
    const hold = new RelayPriorityHold(5000);
    expect(hold.update(2, 0)).toBe(2);
    expect(hold.update(0, 1000)).toBe(2);
    expect(hold.update(0, 5999)).toBe(2);
    expect(hold.update(0, 6000)).toBe(0);
  });

  it("starts the hold over when the priority comes back, so a short pause changes nothing", () => {
    const hold = new RelayPriorityHold(5000);
    hold.update(2, 0);
    hold.update(0, 1000);
    expect(hold.update(2, 4000)).toBe(2);
    expect(hold.update(0, 5000)).toBe(2);
    expect(hold.update(0, 9999)).toBe(2);
    expect(hold.update(0, 10_000)).toBe(0);
  });

  it("steps down to the last lower value once the hold ran out", () => {
    const hold = new RelayPriorityHold(5000);
    hold.update(3, 0);
    hold.update(1, 100);
    expect(hold.update(1, 5100)).toBe(1);
    hold.reset();
    expect(hold.current()).toBe(0);
  });
});

describe("relayMayYield", () => {
  const since = 0;
  const after = RELAY_PRIORITY_TUNING.yieldHoldMs;

  it("gives way only to a strictly higher priority", () => {
    expect(relayMayYield({ current: 0, asking: 1, since, now: after })).toBe(true);
    expect(relayMayYield({ current: 1, asking: 3, since, now: after })).toBe(true);
    expect(relayMayYield({ current: 2, asking: 2, since, now: after })).toBe(false);
    expect(relayMayYield({ current: 2, asking: 1, since, now: after })).toBe(false);
  });

  it("keeps a sender it just took for yieldHoldMs", () => {
    expect(relayMayYield({ current: 0, asking: 3, since, now: after - 1 })).toBe(false);
    expect(relayMayYield({ current: 0, asking: 3, since, now: after })).toBe(true);
  });
});

describe("relayMicRms", () => {
  it("is the root of the mean energy over the stretch", () => {
    expect(relayMicRms({ energy: 1, duration: 10 }, { energy: 1.01, duration: 11 })).toBeCloseTo(
      0.1,
    );
    expect(relayMicRms({ energy: 1, duration: 10 }, { energy: 1, duration: 11 })).toBe(0);
  });

  it("is null for an empty or reset stretch", () => {
    expect(relayMicRms({ energy: 1, duration: 10 }, { energy: 1, duration: 10 })).toBeNull();
    expect(relayMicRms({ energy: 2, duration: 10 }, { energy: 1, duration: 11 })).toBeNull();
  });
});
