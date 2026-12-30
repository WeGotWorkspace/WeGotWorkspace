import { describe, expect, it, vi } from "vitest";
import type { MeetDcView } from "@/lib/rtc/session/meet-data-channel";
import {
  MESH_SEND_BUDGET_TUNING,
  MeetMeshSendBudget,
  meshBudgetLinks,
} from "@/meet-core/src/meet-mesh-send-budget";
import { ENCODE_CAP_LEVELS } from "@/meet-core/src/meet-encode-governor";
import { budgetStepView, type StoredViewHint } from "@/meet-core/src/meet-send-encoding";
import {
  HINT_RUNGS,
  SMALL_LINK_BPS,
  VIEW_HINT_TUNING,
  fpsForView,
  rungForView,
} from "@/meet-core/src/meet-video-hints";

const GRID: MeetDcView = { on: true, w: 640, h: 360, dpr: 2, feat: false };
const FEATURED: MeetDcView = { on: true, w: 1280, h: 720, dpr: 2, feat: true };
const SMALL_TILE: MeetDcView = { on: true, w: 160, h: 90, dpr: 1, feat: false };

type FakeLink = { id: string; pc: RTCPeerConnection; estimate: number | null };

/** A call of `views.length` viewers; each link's estimate and audio counter can be set. */
function harness(
  views: MeetDcView[],
  options: { estimate?: number; fixed?: number; encodeFps?: () => number } = {},
) {
  let now = 0;
  const links: FakeLink[] = views.map((_, i) => ({
    id: `v${i}`,
    pc: { connectionState: "connected" } as RTCPeerConnection,
    estimate: options.estimate ?? 400_000,
  }));
  const hints = new Map<string, StoredViewHint>(
    links.map((link, i) => [link.id, { pc: link.pc, view: views[i] as MeetDcView }]),
  );
  // Audio: one 32 kbps stream per link, from bytes counters.
  const audioBytes = new Map<RTCPeerConnection, number>();
  const refresh = vi.fn();
  const encoded = new Map<string, number>();
  const state = { camera: true, sharing: false, fixed: options.fixed ?? null };
  const budget = new MeetMeshSendBudget({
    clock: { now: () => now, setInterval: () => 0, clearInterval: () => {} },
    stats: {
      outgoingBitrate: async (pc) => links.find((link) => link.pc === pc)?.estimate ?? null,
      audioSent: async (pc) => {
        const bytes = (audioBytes.get(pc) ?? 0) + 4000;
        audioBytes.set(pc, bytes);
        return { bytes, at: now };
      },
    },
    links: () => links,
    hints: () => hints,
    ceiling: () => "p720",
    cameraOn: () => state.camera,
    sharing: () => state.sharing,
    micOn: () => true,
    fixedBudgetBps: () => state.fixed,
    refreshEncodings: refresh,
    ...(options.encodeFps
      ? {
          encodeLinks: async () =>
            links.map((link) => {
              encoded.set(link.id, (encoded.get(link.id) ?? 0) + options.encodeFps!());
              return {
                id: link.id,
                targetFps: 24,
                sample: { frames: encoded.get(link.id)!, at: now, reason: "none", sourceFps: 30 },
              };
            }),
        }
      : {}),
  });
  const run = async (ms: number) => {
    for (let t = 0; t < ms; t += MESH_SEND_BUDGET_TUNING.sampleMs) {
      now += MESH_SEND_BUDGET_TUNING.sampleMs;
      await budget.tick();
    }
  };
  return { budget, links, hints, refresh, run, state };
}

describe("budgetStepView", () => {
  it("is sized so the hint ladder picks exactly that rung", () => {
    for (const rung of HINT_RUNGS) {
      const view = budgetStepView(rung.maxBitrate);
      expect(view?.on && rungForView(view)).toEqual(rung);
    }
    expect(budgetStepView(123)).toBeNull();
    // A pinned view stepped down keeps the featured frame rate.
    const pinned = budgetStepView(500_000, true);
    expect(pinned?.on && pinned.feat && fpsForView(pinned)).toBe(VIEW_HINT_TUNING.fpsLarge);
  });
});

describe("meshBudgetLinks", () => {
  it("ranks featured views first and skips links not shown or not connected", () => {
    const shown = { connectionState: "connected" } as RTCPeerConnection;
    const hidden = { connectionState: "connected" } as RTCPeerConnection;
    const down = { connectionState: "connecting" } as RTCPeerConnection;
    const hints = new Map<string, StoredViewHint>([
      ["a", { pc: shown, view: FEATURED }],
      ["b", { pc: hidden, view: { on: false } }],
      ["c", { pc: down, view: GRID }],
    ]);
    const links = meshBudgetLinks(
      [
        { id: "a", pc: shown },
        { id: "b", pc: hidden },
        { id: "c", pc: down },
      ],
      hints,
      () => "p720",
    );
    expect(links.map((link) => [link.id, link.rank])).toEqual([["a", 1]]);
    expect(links[0]?.stepsBps?.every((bps) => bps < (links[0]?.wantBps ?? 0))).toBe(true);
  });
});

describe("MeetMeshSendBudget", () => {
  it("caps nothing until the estimates cover a whole window", async () => {
    const h = harness(Array(8).fill(GRID), { estimate: 100_000 });
    await h.run(MESH_SEND_BUDGET_TUNING.windowMs - 1000);
    expect(h.budget.state().budgetBps).toBeNull();
    expect(h.budget.state().caps).toEqual({});
    expect(h.refresh).not.toHaveBeenCalled();
  });

  it("8 viewers on a 2 Mbps uplink: within the budget, audio first, no one off", async () => {
    // Eight links that each estimate 250 kbps: 2 Mbps together, never one link's 250 kbps.
    const views = [FEATURED, ...Array(5).fill(GRID), SMALL_TILE, SMALL_TILE];
    const h = harness(views, { estimate: 250_000 });
    await h.run(MESH_SEND_BUDGET_TUNING.windowMs + 2000);
    const state = h.budget.state();
    expect(state.audioBps).toBeGreaterThan(0);
    expect(state.budgetBps).toBe(2_000_000 * MESH_SEND_BUDGET_TUNING.margin - state.audioBps);
    expect(state.plannedBps).toBeLessThanOrEqual(state.budgetBps as number);
    expect(Object.values(state.caps)).not.toContain("off");
    // The featured view keeps the highest rung of anyone.
    const rate = (id: string) =>
      state.caps[id] === undefined
        ? Infinity
        : state.caps[id] === "small"
          ? SMALL_LINK_BPS
          : (state.caps[id] as number);
    for (const id of ["v1", "v2", "v3", "v4", "v5"])
      expect(rate("v0")).toBeGreaterThanOrEqual(rate(id));
    // Stepped links go to a hint rung, not straight to the small rung.
    expect(Object.values(state.caps).some((cap) => typeof cap === "number")).toBe(true);
    expect(h.refresh).toHaveBeenCalledTimes(1);
  });

  it("steps links back up once the estimates rise, and leaves a fitting call alone", async () => {
    const h = harness(Array(4).fill(GRID), { estimate: 250_000 });
    await h.run(MESH_SEND_BUDGET_TUNING.windowMs + 2000);
    expect(Object.keys(h.budget.state().caps).length).toBeGreaterThan(0);
    for (const link of h.links) link.estimate = 3_000_000;
    await h.run(MESH_SEND_BUDGET_TUNING.windowMs + 2000);
    expect(h.budget.state().caps).toEqual({});
    expect(h.budget.sendTree().capped?.size).toBe(0);
  });

  it("a link without an estimate holds the sum back instead of shrinking it", async () => {
    const h = harness(Array(4).fill(GRID), { estimate: 250_000 });
    (h.links[0] as FakeLink).estimate = null;
    await h.run(MESH_SEND_BUDGET_TUNING.windowMs + 2000);
    expect(h.budget.state().budgetBps).toBeNull();
    expect(h.budget.state().caps).toEqual({});
  });

  it("with the camera off there is no video to cap", async () => {
    const h = harness(Array(4).fill(GRID), { estimate: 100_000 });
    h.state.camera = false;
    await h.run(MESH_SEND_BUDGET_TUNING.windowMs + 2000);
    expect(h.budget.state().caps).toEqual({});
  });

  it("a live share is held to the budget with the camera off", async () => {
    const h = harness(Array(8).fill(GRID), { estimate: 100_000 });
    h.state.camera = false;
    h.state.sharing = true;
    await h.run(MESH_SEND_BUDGET_TUNING.windowMs + 2000);
    const state = h.budget.state();
    expect(state.plannedBps).toBeGreaterThan(0);
    expect(state.plannedBps).toBeLessThanOrEqual(state.budgetBps as number);
    expect(Object.keys(state.caps).length).toBeGreaterThan(0);
  });

  it("a fixed budget (development e2e) holds at once", async () => {
    const h = harness(Array(8).fill(GRID), { fixed: 1_000_000 });
    await h.run(1000);
    const state = h.budget.state();
    expect(state.plannedBps).toBeLessThanOrEqual(state.budgetBps as number);
    const tree = h.budget.sendTree();
    expect((tree.capped?.size ?? 0) + (tree.steps?.size ?? 0)).toBeGreaterThan(0);
  });

  it("an encoder that cannot keep up caps every pinned link and prices the cap (#3023)", async () => {
    const h = harness(Array(9).fill(FEATURED), { estimate: 5_000_000, encodeFps: () => 3 });
    await h.run(5000);
    const tree = h.budget.sendTree();
    expect(tree.encodeCap).toEqual(ENCODE_CAP_LEVELS[0]);
    expect(h.budget.state().encode).toMatchObject({ level: 0, judged: 9, starved: 9 });
    expect(h.refresh).toHaveBeenCalled();
    // Each pinned link is priced at the cap's rung, not 720p.
    expect(h.budget.state().plannedBps).toBe(9 * 800_000);
    // Camera off: the cap goes.
    h.state.camera = false;
    await h.run(1000);
    expect(h.budget.sendTree().encodeCap).toBeNull();
  });
});
