import { describe, expect, it } from "vitest";
import {
  fitSendBudget,
  fitSendBudgetSteps,
  sendBudgetCost,
  type SendBudgetLink,
} from "@/lib/rtc/session/send-budget";

const SMALL = 120_000;

function link(id: string, wantBps: number, rank = 0): SendBudgetLink {
  return { id, wantBps, rank };
}

/**
 * Tonight's iPhone 13 on home Wi-Fi (#2839): 7 bots pinned it (featured, the
 * 540 rung at 0.8 Mbps), two phones show it small; budget 2.28 Mbps. It sent
 * about 5.9 Mbps directly.
 */
const IPHONE_WIFI_LINKS = [
  ...["b1", "b2", "b3", "b4", "b5", "b6", "b7"].map((id) => link(id, 800_000, 1)),
  link("a23", 250_000),
  link("a06", 250_000),
];

describe("fitSendBudget", () => {
  it("leaves every link full while the wants fit, or without a budget", () => {
    const links = [link("a", 800_000), link("b", 500_000)];
    expect([...fitSendBudget(links, 1_300_000, SMALL).values()]).toEqual(["full", "full"]);
    expect([...fitSendBudget(links, null, SMALL).values()]).toEqual(["full", "full"]);
  });

  it("keeps the iPhone 13's pinned direct send within its 2.28 Mbps budget", () => {
    const budget = 2_280_000;
    const tiers = fitSendBudget(IPHONE_WIFI_LINKS, budget, SMALL);
    const cost = sendBudgetCost(IPHONE_WIFI_LINKS, tiers, SMALL);
    expect(cost).toBeLessThanOrEqual(budget);
    // Everyone still sees the speaker: all nine fit at the small rung (1.08 Mbps).
    expect([...tiers.values()].filter((tier) => tier === "off")).toEqual([]);
    // The left-over budget lifts the first pinned viewer to its full rung, within the headroom.
    expect([...tiers].filter(([, tier]) => tier === "full").map(([id]) => id)).toEqual(["b1"]);
    expect(tiers.get("a23")).toBe("small");
  });

  it("turns the least important links off on a 4G budget (0.43 Mbps)", () => {
    const tiers = fitSendBudget(IPHONE_WIFI_LINKS, 430_000, SMALL);
    expect(sendBudgetCost(IPHONE_WIFI_LINKS, tiers, SMALL)).toBeLessThanOrEqual(430_000);
    expect([...tiers].filter(([, tier]) => tier !== "off").map(([id]) => id)).toEqual([
      "b1",
      "b2",
      "b3",
    ]);
    expect(tiers.get("a06")).toBe("off");
  });

  it("puts featured links before grid links, and the most important keeps the small rung", () => {
    const links = [link("grid", 800_000), link("pin", 800_000, 1)];
    const tiers = fitSendBudget(links, 1_100_000, SMALL);
    expect(tiers.get("pin")).toBe("full");
    expect(tiers.get("grid")).toBe("small");
    // Below even one small rung: the first link still gets it.
    const starved = fitSendBudget(links, 50_000, SMALL);
    expect(starved.get("pin")).toBe("small");
    expect(starved.get("grid")).toBe("off");
  });

  it("counts a link that wants no more than the small rung as full", () => {
    const tiers = fitSendBudget([link("big", 800_000), link("tiny", 100_000)], 500_000, SMALL);
    expect(tiers.get("tiny")).toBe("full");
    expect(tiers.get("big")).toBe("small");
  });

  it("keeps a full link full on a wobble, and lifts a new one only with headroom", () => {
    const links = [link("a", 800_000), link("b", 800_000)];
    // 0.8 + 0.12 = 0.92 Mbps: within 0.95 for a link that was full, above 0.9 × 0.95 for a new one.
    const kept = fitSendBudget(links, 950_000, SMALL, new Map([["b", "full"]]));
    expect(kept.get("b")).toBe("full");
    expect(kept.get("a")).toBe("small");
    const fresh = fitSendBudget(links, 950_000, SMALL);
    expect([...fresh.values()]).toEqual(["small", "small"]);
  });

  it("never turns off a link that keeps the small rung, even over budget", () => {
    const links = [link("pin", 800_000, 1), { ...link("kid", 800_000, -1), keepSmall: true }];
    const tiers = fitSendBudget(links, 150_000, SMALL);
    expect(tiers.get("pin")).toBe("small");
    expect(tiers.get("kid")).toBe("small");
  });
});

describe("fitSendBudgetSteps", () => {
  const STEPS = [800_000, 500_000, 250_000];
  const stepped = (id: string, wantBps: number, rank = 0): SendBudgetLink => ({
    id,
    wantBps,
    rank,
    stepsBps: STEPS.filter((bps) => bps < wantBps),
  });

  it("steps a link that does not fit in full to the best rung that fits", () => {
    const links = [stepped("a", 1_200_000, 1), stepped("b", 1_200_000)];
    // 1.4 Mbps: a stays full (it was), b takes the small rung in what is left.
    const fit = fitSendBudgetSteps(links, 1_400_000, SMALL, new Map([["a", "full"]]));
    expect(fit.tiers.get("a")).toBe("full");
    expect(fit.steps.get("b")).toBeUndefined();
    const tight = fitSendBudgetSteps(links, 1_100_000, SMALL);
    expect(tight.steps.get("a")).toBe(800_000);
    expect(tight.tiers.get("b")).toBe("small");
    expect(sendBudgetCost(links, tight.tiers, SMALL, tight.steps)).toBeLessThanOrEqual(1_100_000);
  });

  it("moves up a rung only within the headroom, but holds a rung it already has", () => {
    const links = [stepped("a", 1_200_000)];
    // 850 kbps: 800 kbps is above 90% of it, so a link coming from the small rung waits.
    const up = fitSendBudgetSteps(links, 850_000, SMALL, new Map([["a", "small"]]));
    expect(up.steps.get("a")).toBe(500_000);
    const held = fitSendBudgetSteps(
      links,
      850_000,
      SMALL,
      new Map([["a", "small"]]),
      new Map([["a", 800_000]]),
    );
    expect(held.steps.get("a")).toBe(800_000);
  });

  it("without steps it is fitSendBudget", () => {
    const fit = fitSendBudgetSteps(IPHONE_WIFI_LINKS, 2_280_000, SMALL);
    expect(fit.tiers).toEqual(fitSendBudget(IPHONE_WIFI_LINKS, 2_280_000, SMALL));
    expect(fit.steps.size).toBe(0);
  });
});
