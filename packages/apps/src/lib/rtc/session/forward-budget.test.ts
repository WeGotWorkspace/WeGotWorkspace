import { describe, expect, it } from "vitest";

import {
  FWD_BUDGET_BURST,
  FWD_SENDER_BURST,
  ForwardBudget,
  TokenBucket,
} from "@/lib/rtc/session/forward-budget";

describe("forward-budget (#2546)", () => {
  it("nacks beyond the per-sender and total budget", () => {
    let now = 0;
    const budget = new ForwardBudget(() => now);
    let accepted = 0;
    for (let i = 0; i < FWD_SENDER_BURST + 5; i += 1) if (budget.take("a")) accepted += 1;
    expect(accepted).toBe(FWD_SENDER_BURST);
    // Other senders share the total: 40 in all.
    let total = accepted;
    for (const sender of ["b", "c", "d"]) {
      for (let i = 0; i < FWD_SENDER_BURST; i += 1) if (budget.take(sender)) total += 1;
    }
    expect(total).toBe(FWD_BUDGET_BURST);
    // One second later the per-sender rate (8/s) refills, not the burst.
    now = 1_000;
    let refilled = 0;
    for (let i = 0; i < 20; i += 1) if (budget.take("e")) refilled += 1;
    expect(refilled).toBe(16);
    expect(budget.take("e")).toBe(false);
  });

  it("allows one nack per sender and target a second", () => {
    let now = 0;
    const budget = new ForwardBudget(() => now);
    expect(budget.mayNack("a", "b")).toBe(true);
    expect(budget.mayNack("a", "b")).toBe(false);
    expect(budget.mayNack("a", "c")).toBe(true);
    now = 999;
    expect(budget.mayNack("a", "b")).toBe(false);
    now = 1_000;
    expect(budget.mayNack("a", "b")).toBe(true);
  });

  it("forgets a gone peer's buckets and nack times", () => {
    const now = 0;
    const budget = new ForwardBudget(() => now);
    for (let i = 0; i < FWD_SENDER_BURST; i += 1) budget.take("a");
    expect(budget.take("a")).toBe(false);
    budget.mayNack("x", "a");
    budget.forget("a");
    expect(budget.mayNack("x", "a")).toBe(true);
  });

  it("token bucket refills by rate and caps at burst", () => {
    const bucket = new TokenBucket(100, 100, 0);
    let n = 0;
    while (bucket.take(0)) n += 1;
    expect(n).toBe(100);
    expect(bucket.take(5)).toBe(false);
    expect(bucket.take(10)).toBe(true);
    let later = 0;
    while (bucket.take(60_000)) later += 1;
    expect(later).toBe(100);
  });
});
