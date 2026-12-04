import { describe, expect, it } from "vitest";
import {
  MEET_RELAY_TUNING,
  planRelayTree,
  relayHealthBad,
  type RelayPlan,
  type RelayPlanInput,
  type RelayViewer,
  viewWantsForward,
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
      forwarded: new Set(),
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
      forwarded: new Set(),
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
    forwarded: new Set(),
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
    const only: RelayPlan = {
      relays: new Map([["v1", ["v2", "v3"]]]),
      direct: [],
      drops: [],
      forwarded: new Set(),
    };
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

const LARGE = { on: true, w: 1280, h: 720, dpr: 1, feat: true } as const;

describe("planRelayTree hybrid (#2566)", () => {
  /** Two re-encoded children plus one of them forwarded instead. */
  const ONE_FORWARD_ROOM = 2 * 250_000 + MEET_RELAY_TUNING.upliftBps - 250_000;

  function hybridViewers(
    over: Record<string, Partial<RelayViewer>> = {},
    upBps: number | null = 10_000_000,
  ): RelayViewer[] {
    return ["v1", "v2", "v3", "v4", "v5", "v6"].map((id) =>
      viewer(id, { view: LARGE, forward: true, upBps, ...over[id] }),
    );
  }

  it("picks the relays with the most measured upload", () => {
    const viewers = hybridViewers({
      v1: { upBps: 2_000_000 },
      v2: { upBps: 2_000_000 },
      v5: { upBps: 20_000_000 },
      v6: { upBps: 12_000_000 },
    });
    const plan = planRelayTree(input({ viewers }));
    expect([...plan.relays.keys()].sort()).toEqual(["v5", "v6"]);
  });

  it("forwards large tiles while the relay's upload covers the uplift stream per child", () => {
    const plan = planRelayTree(input({ viewers: hybridViewers() }));
    const children = [...plan.relays.values()].flat();
    expect(children).toHaveLength(4);
    expect([...plan.forwarded].sort()).toEqual([...children].sort());
  });

  it("re-encodes the children that do not fit the relay's upload", () => {
    // Two children re-encoded cost 500 kbps; each forward adds 1.25 Mbps over that,
    // and a new forward must leave the start margin free.
    const up = ONE_FORWARD_ROOM / MEET_RELAY_TUNING.forwardStartShare;
    const plan = planRelayTree(input({ viewers: hybridViewers({}, up) }));
    expect(plan.relays.size).toBe(2);
    for (const kids of plan.relays.values()) {
      expect(kids).toHaveLength(2);
      expect(kids.filter((kid) => plan.forwarded.has(kid))).toHaveLength(1);
    }
  });

  it("re-encodes small tiles", () => {
    const viewers = hybridViewers({ v3: { view: SHOWN }, v4: { view: SHOWN } });
    const plan = planRelayTree(input({ viewers }));
    expect(plan.forwarded.has("v3")).toBe(false);
    expect(plan.forwarded.has("v4")).toBe(false);
    expect(plan.forwarded.size).toBe(2);
  });

  it("never forwards through a relay that cannot, or has no measurement yet", () => {
    const none = planRelayTree(input({ viewers: hybridViewers({ v1: { forward: false } }) }));
    expect(none.relays.get("v1")?.some((kid) => none.forwarded.has(kid))).toBe(false);
    const unmeasured = planRelayTree(input({ viewers: hybridViewers({}, null) }));
    expect(unmeasured.relays.size).toBe(2);
    expect(unmeasured.forwarded.size).toBe(0);
  });

  it("keeps children forwarded last time ahead of new ones", () => {
    // Room for one forward per relay: two re-encodes plus one forward.
    const up = ONE_FORWARD_ROOM / MEET_RELAY_TUNING.forwardStartShare;
    const viewers = hybridViewers({}, up);
    const first = planRelayTree(input({ viewers }));
    const [ahead, behind] = first.relays.get("v1") ?? [];
    expect(first.forwarded.has(ahead as string)).toBe(true);
    // Last time the second child on v1 was the forwarded one: it keeps that.
    const forwarded = new Set([...first.forwarded].filter((kid) => kid !== ahead));
    forwarded.add(behind as string);
    const next = planRelayTree(input({ viewers, previous: { ...first, forwarded } }));
    expect(next.forwarded.has(behind as string)).toBe(true);
    expect(next.forwarded.has(ahead as string)).toBe(false);
  });

  it("keeps a forwarded child inside the start margin, but starts no new one there", () => {
    // Upload covers one forward exactly: too tight to start one, enough to keep one.
    const viewers = hybridViewers({}, ONE_FORWARD_ROOM);
    const first = planRelayTree(input({ viewers }));
    expect(first.forwarded.size).toBe(0);
    const [kid] = first.relays.get("v1") ?? [];
    const kept = planRelayTree(
      input({ viewers, previous: { ...first, forwarded: new Set([kid as string]) } }),
    );
    expect([...kept.forwarded]).toEqual([kid]);
  });

  it("gives children back to re-encoding when a relay's upload drops", () => {
    const first = planRelayTree(input({ viewers: hybridViewers() }));
    expect(first.forwarded.size).toBe(4);
    const viewers = hybridViewers({ v1: { upBps: 1_000_000 } });
    const next = planRelayTree(input({ viewers, previous: first }));
    expect(next.relays.get("v1")?.some((kid) => next.forwarded.has(kid))).toBe(false);
    expect(next.relays.get("v2")?.every((kid) => next.forwarded.has(kid))).toBe(true);
  });

  it("moves children to another relay when a relay's upload no longer covers re-encoding", () => {
    const first = planRelayTree(input({ viewers: hybridViewers() }));
    const onV1 = first.relays.get("v1") ?? [];
    expect(onV1).toHaveLength(2);
    const viewers = hybridViewers({ v1: { upBps: 250_000 } });
    const next = planRelayTree(input({ viewers, previous: first }));
    expect(next.relays.get("v1")).toHaveLength(1);
    expect(next.relays.get("v2")).toHaveLength(3);
  });

  it("drops a relay that lost all its children and sends them direct-counted", () => {
    const first = planRelayTree(input({ viewers: hybridViewers() }));
    const onV1 = first.relays.get("v1") ?? [];
    const viewers = hybridViewers({ v1: { upBps: 0 } });
    const next = planRelayTree(input({ viewers, previous: first }));
    expect(next.relays.has("v1")).toBe(false);
    expect(next.direct).toContain("v1");
    for (const kid of onV1) expect(next.relays.get("v2")).toContain(kid);
  });

  it("forwards nothing without a tree", () => {
    const plan = planRelayTree(input({ viewers: hybridViewers(), cameraOn: false }));
    expect(plan.forwarded.size).toBe(0);
  });
});

describe("viewWantsForward", () => {
  it("asks for the sender's stream from the 540p rung up", () => {
    expect(viewWantsForward(LARGE)).toBe(true);
    expect(viewWantsForward({ on: true, w: 960, h: 540, dpr: 1, feat: false })).toBe(true);
    expect(viewWantsForward(SHOWN)).toBe(false);
    expect(viewWantsForward({ on: false })).toBe(false);
  });
});
