import { describe, expect, it } from "vitest";
import {
  fitPlanBudget,
  MEET_RELAY_TUNING,
  planRelayTree,
  relayHealthBad,
  type RelayPlan,
  type RelayPlanInput,
  type RelayViewer,
} from "@/meet-core/src/meet-relay-plan";

const SHOWN = { on: true, w: 320, h: 180, dpr: 1, feat: false } as const;
const UP = MEET_RELAY_TUNING.upliftBps;

function viewer(id: string, over: Partial<RelayViewer> = {}): RelayViewer {
  return {
    id,
    view: SHOWN,
    cap: true,
    link: { connected: true, relayed: false },
    directBps: 250_000,
    ...over,
  };
}

function input(over: Partial<RelayPlanInput> = {}): RelayPlanInput {
  return {
    now: 100_000,
    cameraOn: true,
    sharing: false,
    viewers: ["v1", "v2", "v3", "v4", "v5"].map((id) => viewer(id)),
    budgetBps: 10_000_000,
    health: new Map(),
    relayHoldUntil: new Map(),
    childHoldUntil: new Map(),
    previous: null,
    ...over,
  };
}

function relays(plan: RelayPlan): Record<string, string[]> {
  return Object.fromEntries(plan.relays);
}

describe("planRelayTree children", () => {
  it("keeps a viewer that never sent relay-cap direct and counts its direct cost", () => {
    const viewers = [
      ...["v1", "v2", "v3", "v4", "v5"].map((id) => viewer(id)),
      viewer("v6", { cap: null, directBps: 1_000_000 }),
    ];
    const plan = planRelayTree(input({ viewers }));
    expect(Object.values(relays(plan)).flat()).not.toContain("v6");
    expect(plan.direct).toEqual(["v6"]);
    // Two relays plus v6's direct video do not fit; one relay does.
    const tight = planRelayTree(input({ viewers, budgetBps: 2 * UP + 999_999 }));
    expect(tight.relays.size).toBe(1);
    expect(tight.direct).toContain("v6");
  });

  it("never plans a child whose link to the sender is down", () => {
    // A peer that vanished without leaving keeps its hint until it times out.
    const viewers = [
      ...["v1", "v2", "v3", "v4", "v5"].map((id) => viewer(id)),
      viewer("v6", { link: { connected: false, relayed: false } }),
    ];
    const plan = planRelayTree(input({ viewers }));
    expect(Object.values(relays(plan)).flat()).not.toContain("v6");
    expect(plan.direct).toContain("v6");
  });

  it("kicks in above a development build's own threshold", () => {
    const viewers = ["v1", "v2"].map((id) => viewer(id));
    expect(planRelayTree(input({ viewers })).relays.size).toBe(0);
    expect(relays(planRelayTree(input({ viewers, kickInViewers: 1 })))).toEqual({ v1: ["v2"] });
  });

  it("lets a viewer that may not relay (cap false) be a child", () => {
    const viewers = [
      ...["v1", "v2", "v3", "v4"].map((id) => viewer(id)),
      viewer("v5", { cap: false }),
    ];
    expect(Object.values(relays(planRelayTree(input({ viewers })))).flat()).toContain("v5");
  });
});

describe("planRelayTree kick-in", () => {
  it("plans nothing with K or fewer viewers showing the camera", () => {
    const four = input({ viewers: ["v1", "v2", "v3", "v4"].map((id) => viewer(id)) });
    expect(relays(planRelayTree(four))).toEqual({});
    const hidden = input({
      viewers: [
        ...["v1", "v2", "v3", "v4"].map((id) => viewer(id)),
        viewer("v5", { view: { on: false } }),
      ],
    });
    expect(relays(planRelayTree(hidden))).toEqual({});
  });

  it("plans two relays with the lowest ids and spreads the children over them", () => {
    const plan = planRelayTree(input());
    expect(relays(plan)).toEqual({ v1: ["v3", "v5"], v2: ["v4"] });
    expect(plan.direct).toEqual([]);
  });

  it("plans nothing while the camera is off or a share is live", () => {
    expect(relays(planRelayTree(input({ cameraOn: false })))).toEqual({});
    expect(relays(planRelayTree(input({ sharing: true })))).toEqual({});
  });
});

describe("planRelayTree eligibility", () => {
  it("only picks viewers that announced relay-cap ok on a connected non-TURN link", () => {
    const plan = planRelayTree(
      input({
        viewers: [
          viewer("v1", { cap: null }),
          viewer("v2", { cap: false }),
          viewer("v3", { link: { connected: true, relayed: true } }),
          viewer("v4", { link: { connected: false, relayed: false } }),
          viewer("v5"),
          viewer("v6"),
        ],
      }),
    );
    expect([...plan.relays.keys()]).toEqual(["v5", "v6"]);
  });

  it("never picks a relay that does not show the sender itself", () => {
    const plan = planRelayTree(
      input({
        viewers: [viewer("v0", { view: { on: false } }), ...input().viewers],
      }),
    );
    expect(plan.relays.has("v0")).toBe(false);
  });

  it("uses one relay when only one candidate is eligible", () => {
    const plan = planRelayTree(
      input({
        viewers: [
          viewer("v1"),
          ...["v2", "v3", "v4", "v5"].map((id) => viewer(id, { cap: false })),
        ],
      }),
    );
    expect(relays(plan)).toEqual({ v1: ["v2", "v3", "v4", "v5"] });
  });

  it("counts a candidate with no health report as healthy", () => {
    const plan = planRelayTree(input({ health: new Map() }));
    expect(plan.relays.size).toBe(2);
  });

  it("skips a relay dropped in the last 30 s", () => {
    const plan = planRelayTree(input({ relayHoldUntil: new Map([["v1", 100_000 + 1]]) }));
    expect([...plan.relays.keys()]).toEqual(["v2", "v3"]);
    const later = planRelayTree(input({ relayHoldUntil: new Map([["v1", 100_000]]) }));
    expect([...later.relays.keys()]).toEqual(["v1", "v2"]);
  });
});

describe("planRelayTree budget", () => {
  it("plans no tree while there is no budget median yet", () => {
    expect(relays(planRelayTree(input({ budgetBps: null })))).toEqual({});
  });

  it("uses one relay when the budget fits one but not two", () => {
    // R=2: 2 × uplift, every viewer served. R=1: 1 × uplift plus nothing direct.
    const plan = planRelayTree(input({ budgetBps: UP + 100_000 }));
    expect(relays(plan)).toEqual({ v1: ["v2", "v3", "v4", "v5"] });
  });

  it("plans no tree when even one relay does not fit", () => {
    expect(relays(planRelayTree(input({ budgetBps: UP - 1 })))).toEqual({});
  });

  it("counts the direct links that remain in the cost", () => {
    // Eight viewers, F = 6: with one relay two stay direct at 250 kbps each.
    const viewers = ["v1", "v2", "v3", "v4", "v5", "v6", "v7", "v8", "v9"].map((id) =>
      viewer(id, { cap: id === "v1" }),
    );
    expect(relays(planRelayTree(input({ viewers, budgetBps: UP + 499_999 })))).toEqual({});
    const plan = planRelayTree(input({ viewers, budgetBps: UP + 500_000 }));
    expect(relays(plan)).toEqual({ v1: ["v2", "v3", "v4", "v5", "v6", "v7"] });
    expect(plan.direct).toEqual(["v8", "v9"]);
  });
});

describe("planRelayTree children", () => {
  it("gives a relay at most F children and leaves the rest direct", () => {
    const ids = Array.from({ length: 16 }, (_, index) => `p${String(index).padStart(2, "0")}`);
    const plan = planRelayTree(input({ viewers: ids.map((id) => viewer(id)) }));
    expect(plan.relays.get("p00")).toHaveLength(MEET_RELAY_TUNING.maxChildren);
    expect(plan.relays.get("p01")).toHaveLength(MEET_RELAY_TUNING.maxChildren);
    expect(plan.direct).toEqual(["p14", "p15"]);
  });

  it("keeps sticky relays and children with their relay", () => {
    const previous: RelayPlan = {
      relays: new Map([
        ["v4", ["v1", "v2"]],
        ["v5", ["v3"]],
      ]),
      direct: [],
      drops: [],
    };
    const plan = planRelayTree(input({ previous }));
    expect(relays(plan)).toEqual({ v4: ["v1", "v2"], v5: ["v3"] });
  });

  it("puts a new child on the relay with the fewest children", () => {
    const previous: RelayPlan = {
      relays: new Map([
        ["v1", ["v3", "v4"]],
        ["v2", ["v5"]],
      ]),
      direct: [],
      drops: [],
    };
    const plan = planRelayTree(input({ previous, viewers: [...input().viewers, viewer("v6")] }));
    expect(relays(plan)).toEqual({ v1: ["v3", "v4"], v2: ["v5", "v6"] });
  });

  it("holds a child that fell back direct for 30 s", () => {
    const plan = planRelayTree(input({ childHoldUntil: new Map([["v3", 100_001]]) }));
    expect(relays(plan)).toEqual({ v1: ["v4"], v2: ["v5"] });
    expect(plan.direct).toEqual(["v3"]);
  });

  it("keeps a held child on direct video instead of making it a relay", () => {
    const plan = planRelayTree(input({ childHoldUntil: new Map([["v1", 100_001]]) }));
    expect(relays(plan)).toEqual({ v2: ["v4"], v3: ["v5"] });
    expect(plan.direct).toEqual(["v1"]);
    const over = planRelayTree(input({ childHoldUntil: new Map([["v1", 100_000]]) }));
    expect(over.relays.has("v1")).toBe(true);
  });

  it("leaves out a relay that ends up with no children", () => {
    const plan = planRelayTree(
      input({
        viewers: ["v1", "v2", "v3", "v4", "v5"].map((id) => viewer(id)),
        childHoldUntil: new Map(["v2", "v3", "v4", "v5"].map((id) => [id, 200_000])),
      }),
    );
    expect(relays(plan)).toEqual({});
    expect(plan.direct).toEqual(["v1", "v2", "v3", "v4", "v5"]);
  });
});

describe("planRelayTree health", () => {
  const previous: RelayPlan = {
    relays: new Map([
      ["v1", ["v3", "v5"]],
      ["v2", ["v4"]],
    ]),
    direct: [],
    drops: [],
  };

  it("drops a relay that is bad for more than 5 s and moves its children", () => {
    const health = new Map([["v1", { lim: "cpu" as const, enc: 2, badSince: 94_999 }]]);
    const plan = planRelayTree(input({ previous, health }));
    expect(plan.drops).toEqual(["v1"]);
    expect(plan.relays.has("v1")).toBe(false);
    // Spec: a dropped relay's children go to the other relay while it has room.
    // No new relay is picked on the drop tick.
    expect(relays(plan)).toEqual({ v2: ["v4", "v1", "v3", "v5"] });
    expect(plan.direct).toEqual([]);
  });

  it("sends a dropped relay's children direct when no other relay is left", () => {
    const only: RelayPlan = { relays: new Map([["v1", ["v2", "v3"]]]), direct: [], drops: [] };
    const health = new Map([["v1", { lim: "cpu" as const, enc: 2, badSince: 94_999 }]]);
    const plan = planRelayTree(input({ previous: only, health }));
    expect(plan.drops).toEqual(["v1"]);
    expect(relays(plan)).toEqual({});
    expect(plan.direct).toEqual(["v1", "v2", "v3", "v4", "v5"]);
  });

  it("never picks a viewer with a bad report as a new relay", () => {
    const health = new Map([["v1", { lim: "cpu" as const, enc: 0, badSince: 90_000 }]]);
    const plan = planRelayTree(input({ health }));
    expect(relays(plan)).toEqual({ v2: ["v1", "v5"], v3: ["v4"] });
  });

  it("keeps a relay that has been bad for 5 s or less", () => {
    const health = new Map([["v1", { lim: "cpu" as const, enc: 2, badSince: 95_000 }]]);
    const plan = planRelayTree(input({ previous, health }));
    expect(plan.drops).toEqual([]);
    expect(relays(plan)).toEqual({ v1: ["v3", "v5"], v2: ["v4"] });
  });

  it("judges a report bad on cpu or on more forwards than planned children", () => {
    expect(relayHealthBad({ lim: "cpu", enc: 1 }, 2)).toBe(true);
    expect(relayHealthBad({ lim: "none", enc: 3 }, 2)).toBe(true);
    expect(relayHealthBad({ lim: "bandwidth", enc: 2 }, 2)).toBe(false);
    expect(relayHealthBad({ lim: "none", enc: 0 }, 2)).toBe(false);
  });
});

/**
 * Tonight's phone round (2026-12-18, #2936, #2839): a phone pinned by 7 bots
 * in a 10-person call on the frames path. Bots show it featured (the 540 rung,
 * 0.8 Mbps directly); the other two phones have no frame channels (cap null)
 * and show it small. Relays keep their own direct video.
 */
describe("planRelayTree on a weak uplink (#2936)", () => {
  const PINNED = { on: true, w: 1280, h: 720, dpr: 1, feat: true } as const;
  const RUNGS = [1_200_000, 500_000, 150_000];
  const FLOOR = 120_000;
  const bots = ["b1", "b2", "b3", "b4", "b5", "b6", "b7"].map((id) =>
    viewer(id, { view: PINNED, directBps: 800_000 }),
  );
  const phones = ["p1", "p2"].map((id) => viewer(id, { cap: null, directBps: 120_000 }));
  const call = (budgetBps: number, over: Partial<RelayPlanInput> = {}): RelayPlanInput =>
    input({
      viewers: [...bots, ...phones],
      budgetBps,
      relayBps: RUNGS[0],
      relaysKeepDirect: true,
      ...over,
    });
  const withBudget = (budgetBps: number, over: Partial<RelayPlanInput> = {}) =>
    call(budgetBps, { relayRungs: RUNGS, directFloorBps: FLOOR, ...over });
  /** What the plan sends with every paid direct link at the floor. */
  const floorCost = (plan: RelayPlan): number =>
    plan.relays.size * (plan.relayBps ?? 0) +
    [...plan.direct, ...plan.relays.keys()].length * FLOOR;

  it("had no tree on the A23's 1.7 Mbps budget (one relay priced at 2.24 Mbps)", () => {
    expect(planRelayTree(call(1_700_000)).relays.size).toBe(0);
  });

  it("gives the A23 one relay at the main rung once direct links may drop to the floor", () => {
    const plan = planRelayTree(withBudget(1_700_000));
    expect(plan.relays.size).toBe(1);
    expect(plan.relayBps).toBe(1_200_000);
    expect(relays(plan)).toEqual({ b1: ["b2", "b3", "b4", "b5", "b6", "b7"] });
    expect(plan.direct).toEqual(["p1", "p2"]);
    expect(floorCost(plan)).toBeLessThanOrEqual(1_700_000);
  });

  it("gives the iPhone 13 on Wi-Fi (2.28 Mbps) one relay at the main rung", () => {
    const plan = planRelayTree(withBudget(2_280_000));
    expect(plan.relayBps).toBe(1_200_000);
    expect(plan.relays.size).toBe(1);
    expect(floorCost(plan)).toBeLessThanOrEqual(2_280_000);
  });

  it("drops the relay rung to 640x360 on a 1.2 Mbps budget", () => {
    const plan = planRelayTree(withBudget(1_200_000));
    expect(plan.relayBps).toBe(500_000);
    expect(plan.relays.size).toBe(1);
    expect(floorCost(plan)).toBeLessThanOrEqual(1_200_000);
  });

  it("drops to the small rung with two relays on a 0.6 Mbps 4G budget", () => {
    const plan = planRelayTree(withBudget(600_000));
    expect(plan.relayBps).toBe(150_000);
    expect(floorCost(plan)).toBeLessThanOrEqual(600_000);
  });

  it("takes the cheapest tree on the iPhone's 0.43 Mbps 4G budget: less than all-direct", () => {
    const plan = planRelayTree(withBudget(430_000));
    expect(plan.relays.size).toBe(1);
    expect(plan.relayBps).toBe(150_000);
    // 0.15 + three direct links at 0.12 = 0.51 Mbps, against 1.08 Mbps all-direct at the floor.
    expect(floorCost(plan)).toBe(510_000);
  });

  it("keeps today's choice wherever today's rule finds a tree", () => {
    const today = planRelayTree(call(5_000_000));
    const now = planRelayTree(withBudget(5_000_000));
    expect(relays(now)).toEqual(relays(today));
    expect(now.relayBps).toBe(1_200_000);
  });

  it("goes back up to a better rung only with headroom", () => {
    const low = planRelayTree(withBudget(1_200_000));
    expect(low.relayBps).toBe(500_000);
    // 1.56 Mbps at the main rung: fits 1.65 Mbps, but not 0.9 × 1.65 after a lower rung.
    expect(planRelayTree(withBudget(1_650_000)).relayBps).toBe(1_200_000);
    expect(planRelayTree(withBudget(1_650_000, { previous: low })).relayBps).toBe(500_000);
    expect(planRelayTree(withBudget(1_800_000, { previous: low })).relayBps).toBe(1_200_000);
  });

  it("keeps a weak device a child, never a relay (relay-cap false)", () => {
    const viewers = [
      ...bots.map((bot) => ({ ...bot, cap: false as const })),
      viewer("mac", { view: PINNED, directBps: 800_000 }),
      ...phones,
    ];
    const plan = planRelayTree(withBudget(1_700_000, { viewers }));
    expect([...plan.relays.keys()]).toEqual(["mac"]);
  });

  it("fits the A23's direct links into what the relay leaves of 1.7 Mbps", () => {
    const plan = planRelayTree(withBudget(1_700_000));
    const viewers = [...bots, ...phones];
    const before = fitPlanBudget({
      viewers,
      plan,
      framesMode: true,
      budgetBps: 1_700_000,
      paused: new Set(),
      relayBps: plan.relayBps,
    });
    // Planned children still on direct video go last, but keep the small rung (6 × 0.12 Mbps).
    expect(before.sendBps).toBeLessThanOrEqual(1_700_000 + 6 * 120_000);
    expect(before.tiers.get("b1")).toBe("small");
    expect(before.tiers.get("p1")).toBe("full");
    expect(before.tiers.get("b7")).toBe("small");
    // Once every child took relayed frames: the relay and the two phones are all that is left.
    const after = fitPlanBudget({
      viewers,
      plan,
      framesMode: true,
      budgetBps: 1_700_000,
      paused: new Set(plan.relays.get("b1")),
      relayBps: plan.relayBps,
    });
    expect([...after.tiers.keys()].sort()).toEqual(["b1", "p1", "p2"]);
    expect(after.sendBps).toBe(1_200_000 + 3 * 120_000);
    // No budget: nothing is capped.
    const free = fitPlanBudget({
      viewers,
      plan,
      framesMode: true,
      budgetBps: null,
      paused: new Set(),
    });
    expect([...free.tiers.values()].every((tier) => tier === "full")).toBe(true);
  });

  it("switches no viewer off while the budget warms up, only down to the small rung (#2961)", () => {
    const viewers = [...bots, ...phones];
    const plan = { relays: new Map(), direct: viewers.map((v) => v.id), drops: [] };
    const fit = (warmingUp: boolean) =>
      fitPlanBudget({
        viewers,
        plan,
        framesMode: true,
        budgetBps: 500_000,
        paused: new Set(),
        warmingUp,
      });
    expect([...fit(false).tiers.values()]).toContain("off");
    const warm = fit(true);
    expect([...warm.tiers.values()]).not.toContain("off");
    expect(warm.tiers.get("b1")).toBe("small");
  });

  it("stays all-direct without a floor, as before", () => {
    expect(planRelayTree(call(430_000, { relayRungs: RUNGS })).relays.size).toBe(0);
  });
});
