import { describe, expect, it } from "vitest";
import {
  MEET_TILE_BUDGET_TUNING as T,
  initialMeetTileBudget,
  judgeMeetTileSample,
  meetTileBudgetFloor,
  nextMeetTileBudget,
  readMeetTileBudgetDevice,
  startMeetTileBudget,
  type MeetTileBudgetSample,
  type MeetTileBudgetState,
} from "@/meet-core/src/meet-tile-budget";

const smooth: MeetTileBudgetSample = {
  decoded: 400,
  dropped: 2,
  queueMax: 1,
  drawnFps: 60,
  lagMs: 20,
  shown: 4,
};

function twice(sample: Partial<MeetTileBudgetSample>): Partial<MeetTileBudgetSample>[] {
  return [sample, sample];
}

function run(
  state: MeetTileBudgetState,
  samples: readonly Partial<MeetTileBudgetSample>[],
  start: number,
): { state: MeetTileBudgetState; now: number } {
  let now = start;
  for (const sample of samples) {
    now += T.sampleMs;
    state = nextMeetTileBudget(state, { ...smooth, ...sample }, now);
  }
  return { state, now };
}

describe("initialMeetTileBudget", () => {
  it("starts a cheap Android phone low: 8 cores but 4 GB and a touch screen", () => {
    expect(initialMeetTileBudget({ cores: 8, memoryGb: 4, coarsePointer: true })).toBe(4);
    expect(initialMeetTileBudget({ cores: 8, memoryGb: 2, coarsePointer: true })).toBe(2);
  });

  it("starts an iPhone (no deviceMemory) in the middle, and few cores lower", () => {
    expect(initialMeetTileBudget({ cores: 6, coarsePointer: true })).toBe(6);
    expect(initialMeetTileBudget({ cores: 4, coarsePointer: true })).toBe(3);
  });

  it("starts a laptop high, so a 10-person call fits on one page", () => {
    expect(initialMeetTileBudget({ cores: 10, memoryGb: 8, coarsePointer: false })).toBe(T.max);
    expect(initialMeetTileBudget({ cores: 8, coarsePointer: false })).toBe(T.max);
    expect(initialMeetTileBudget({ cores: 4, memoryGb: 8, coarsePointer: false })).toBe(9);
    expect(initialMeetTileBudget({ cores: 4, memoryGb: 2, coarsePointer: false })).toBe(6);
    expect(initialMeetTileBudget({ cores: 2, coarsePointer: false })).toBe(4);
    expect(initialMeetTileBudget({ coarsePointer: false })).toBe(9);
  });

  it("reads the device from the browser", () => {
    const nav = { hardwareConcurrency: 8, deviceMemory: 4 } as Navigator & { deviceMemory: number };
    expect(readMeetTileBudgetDevice(nav, () => ({ matches: true }))).toEqual({
      cores: 8,
      memoryGb: 4,
      coarsePointer: true,
    });
    expect(readMeetTileBudgetDevice({} as Navigator, undefined)).toEqual({
      cores: undefined,
      memoryGb: undefined,
      coarsePointer: false,
    });
  });
});

describe("judgeMeetTileSample", () => {
  it("reads drops, decode queue and main-thread lag", () => {
    expect(judgeMeetTileSample(smooth)).toBe("ok");
    expect(judgeMeetTileSample({ ...smooth, dropped: 60 })).toBe("behind");
    expect(judgeMeetTileSample({ ...smooth, dropped: 200 })).toBe("severe");
    expect(judgeMeetTileSample({ ...smooth, queueMax: T.behindQueue })).toBe("behind");
    expect(judgeMeetTileSample({ ...smooth, lagMs: 200 })).toBe("behind");
    expect(judgeMeetTileSample({ ...smooth, lagMs: 200 })).toBe("behind");
    expect(judgeMeetTileSample({ ...smooth, lagMs: 500 })).toBe("severe");
  });

  it("does not call a page that draws less often behind while its videos keep up", () => {
    // 5 desktop windows on one Mac: 17–24 drawn frames per second, few drops.
    expect(judgeMeetTileSample({ ...smooth, drawnFps: 17, lagMs: 67, dropped: 8 })).toBe("ok");
  });

  it("ignores the drop share of a handful of frames", () => {
    expect(judgeMeetTileSample({ ...smooth, decoded: 5, dropped: 5 })).toBe("ok");
    expect(
      judgeMeetTileSample({
        decoded: 5,
        dropped: 5,
        queueMax: 0,
        drawnFps: null,
        lagMs: null,
        shown: 4,
      }),
    ).toBe("unknown");
  });
});

describe("nextMeetTileBudget", () => {
  const settled = (budget: number) => startMeetTileBudget(budget, -T.settleMs);

  it("goes down when the device falls behind, two tiles when it is far behind", () => {
    expect(run(settled(6), twice({ dropped: 60, shown: 6 }), 0).state.budget).toBe(5);
    expect(run(settled(6), twice({ lagMs: 500, shown: 6 }), 0).state.budget).toBe(4);
  });

  it("waits for a second bad sample in a row: one stall is not a slow device", () => {
    const one = run(settled(6), [{ lagMs: 500, shown: 6 }], 0);
    expect(one.state.budget).toBe(6);
    const recovered = run(one.state, [{ shown: 6 }, { lagMs: 500, shown: 6 }], one.now);
    expect(recovered.state.budget).toBe(6);
    expect(run(recovered.state, [{ dropped: 60, shown: 6 }], recovered.now).state.budget).toBe(5);
  });

  it("goes below what is on screen, not below the budget alone", () => {
    expect(run(settled(9), twice({ dropped: 60, shown: 4 }), 0).state.budget).toBe(3);
  });

  it("never goes below the minimum, and does not blame tiles when none are shown", () => {
    expect(run(settled(T.min), twice({ lagMs: 500, shown: 2 }), 0).state.budget).toBe(T.min);
    expect(run(settled(6), twice({ lagMs: 500, shown: 0 }), 0).state.budget).toBe(6);
  });

  it("stops at the floor when behind; only a severe sample goes below it", () => {
    const desktop = (budget: number) => startMeetTileBudget(budget, -T.settleMs, T.floorDesktop);
    expect(run(desktop(12), twice({ dropped: 60, shown: 9 }), 0).state.budget).toBe(9);
    expect(run(desktop(12), twice({ dropped: 60, shown: 12 }), 0).state.budget).toBe(11);
    expect(run(desktop(9), twice({ dropped: 60, shown: 9 }), 0).state.budget).toBe(9);
    expect(run(desktop(9), twice({ dropped: 200, shown: 9 }), 0).state.budget).toBe(7);
    const phone = startMeetTileBudget(6, -T.settleMs, T.floorTouch);
    const behind = run(phone, [...twice({ lagMs: 200, shown: 6 })], 0);
    expect(behind.state.budget).toBe(5);
    const again = run(behind.state, [{ shown: 5 }], behind.now + T.settleMs);
    const floor = run(again.state, twice({ lagMs: 200, shown: 5 }), again.now);
    expect(floor.state.budget).toBe(4);
    const held = run(floor.state, [{ shown: 4 }], floor.now + T.settleMs);
    expect(run(held.state, twice({ lagMs: 200, shown: 4 }), held.now).state.budget).toBe(4);
    expect(run(held.state, twice({ lagMs: 500, shown: 4 }), held.now).state.budget).toBe(2);
  });

  it("keeps the floor at the start on a device that starts lower", () => {
    expect(startMeetTileBudget(3, 0, T.floorTouch).floor).toBe(3);
    expect(startMeetTileBudget(12, 0, T.floorDesktop).floor).toBe(9);
  });

  it("puts the floor at 9 tiles on a desktop and 4 on a touch screen", () => {
    expect(meetTileBudgetFloor({ coarsePointer: false })).toBe(9);
    expect(meetTileBudgetFloor({ coarsePointer: true })).toBe(4);
  });

  it("does not judge samples while tiles settle after a change", () => {
    const state = startMeetTileBudget(6, 0);
    const early = nextMeetTileBudget(state, { ...smooth, dropped: 200, shown: 6 }, T.settleMs - 1);
    expect(early.budget).toBe(6);
  });

  it("goes up one tile only after a full page ran smoothly for the wait", () => {
    const calmSamples = Math.ceil(T.upAfterMs / T.sampleMs);
    const almost = run(settled(4), Array(calmSamples).fill({ shown: 4 }), 0);
    expect(almost.state.budget).toBe(4);
    const after = run(almost.state, [{ shown: 4 }], almost.now);
    expect(after.state.budget).toBe(5);
    expect(after.state.last).toBe("up");
  });

  it("does not go up while the page is not full", () => {
    const samples = Array(Math.ceil((T.upAfterMs * 3) / T.sampleMs)).fill({ shown: 3 });
    expect(run(settled(4), samples, 0).state.budget).toBe(4);
  });

  it("one bad sample restarts the calm stretch", () => {
    const half = Array(Math.ceil(T.upAfterMs / T.sampleMs / 2)).fill({ shown: 4 });
    const a = run(settled(4), half, 0);
    const b = run(a.state, [{ queueMax: T.behindQueue, shown: 2 }], a.now);
    expect(b.state.calmSince).toBeNull();
  });

  it("waits twice as long after falling behind right after a step up (no flip-flop)", () => {
    const calm = Array(Math.ceil(T.upAfterMs / T.sampleMs) + 1).fill({ shown: 4 });
    const up = run(settled(4), calm, 0);
    expect(up.state.budget).toBe(5);
    const settle = Array(Math.ceil(T.settleMs / T.sampleMs)).fill({ shown: 5 });
    const settledUp = run(up.state, settle, up.now);
    const down = run(settledUp.state, twice({ dropped: 60, shown: 5 }), settledUp.now);
    expect(down.state.budget).toBe(4);
    expect(down.state.upWaitMs).toBe(T.upAfterMs * 2);
  });

  it("stops at the maximum", () => {
    const calm = Array(Math.ceil(T.upAfterMs / T.sampleMs) + 2).fill({ shown: T.max });
    expect(run(settled(T.max), calm, 0).state.budget).toBe(T.max);
  });

  it("changes nothing on a sample that says nothing", () => {
    const state = settled(5);
    const next = nextMeetTileBudget(
      state,
      { decoded: 0, dropped: 0, queueMax: 0, drawnFps: null, lagMs: null, shown: 5 },
      T.sampleMs,
    );
    expect(next).toBe(state);
  });
});
