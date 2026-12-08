import { describe, expect, it } from "vitest";
import {
  FramesRungGate,
  FramesRungRouter,
  FramesRungWish,
  FramesSmallRungSwitch,
  framesRungsOfWant,
  framesViewWantsSmall,
  framesWantOfRungs,
} from "@/lib/rtc/frames/frames-rung";
import { FRAMES_TUNING } from "@/lib/rtc/frames/frames-tuning";
import type { FramesRung } from "@/lib/rtc/frames/frames-wire";

describe("rung wants", () => {
  it("maps wants to rungs and back", () => {
    expect(framesRungsOfWant("main")).toEqual([0]);
    expect(framesRungsOfWant("small")).toEqual([1]);
    expect(framesRungsOfWant("both")).toEqual([0, 1]);
    expect(framesWantOfRungs([1, 0])).toBe("both");
    expect(framesWantOfRungs(new Set<FramesRung>([1]))).toBe("small");
    expect(framesWantOfRungs([0])).toBe("main");
    expect(framesWantOfRungs([])).toBeNull();
    // A share rung is not a camera rung.
    expect(framesWantOfRungs([2])).toBeNull();
  });

  it("wants the small rung for a view hint of 180 px or less, or in low-data mode", () => {
    expect(framesViewWantsSmall(180)).toBe(true);
    expect(framesViewWantsSmall(120)).toBe(true);
    expect(framesViewWantsSmall(270)).toBe(false);
    expect(framesViewWantsSmall(null)).toBe(false);
    expect(framesViewWantsSmall(540, true)).toBe(true);
  });
});

describe("FramesRungWish", () => {
  function wish() {
    const wants: string[] = [];
    const value = new FramesRungWish({ onWant: (want) => wants.push(want) });
    return { value, wants };
  }

  it("follows the view hint", () => {
    const { value, wants } = wish();
    expect(value.want).toBe("main");
    value.setView(180);
    value.setView(180);
    value.setView(540);
    expect(wants).toEqual(["small", "main"]);
  });

  it("follows low-data mode", () => {
    const { value, wants } = wish();
    value.setView(540);
    value.setLowData(true);
    value.setLowData(false);
    expect(wants).toEqual(["small", "main"]);
  });

  it("moves to the small rung on a slow link and tries main again after the hold", () => {
    const { value, wants } = wish();
    value.setView(540);
    expect(value.slow(1000)).toBe("small");
    expect(value.want).toBe("small");
    value.tick(1000 + FRAMES_TUNING.rungSlowHoldMs - 1);
    expect(value.want).toBe("small");
    value.tick(1000 + FRAMES_TUNING.rungSlowHoldMs);
    expect(wants).toEqual(["small", "main"]);
  });

  it("doubles the hold when main is slow again right after a try, up to the max", () => {
    const { value } = wish();
    let now = 0;
    const holds: number[] = [];
    for (let round = 0; round < 6; round++) {
      value.slow(now);
      const start = now;
      while (value.want === "small") {
        now += 1000;
        value.tick(now);
      }
      holds.push(now - start);
      now += 1000;
    }
    const base = FRAMES_TUNING.rungSlowHoldMs;
    expect(holds).toEqual([base, base * 2, base * 4, base * 8, base * 8, base * 8]);
    expect(base * 8).toBe(FRAMES_TUNING.rungSlowHoldMaxMs);
  });

  it("starts from the base hold when main held well for a whole hold", () => {
    const { value } = wish();
    value.slow(0);
    value.tick(FRAMES_TUNING.rungSlowHoldMs);
    expect(value.want).toBe("main");
    const later = FRAMES_TUNING.rungSlowHoldMs * 3;
    value.slow(later);
    value.tick(later + FRAMES_TUNING.rungSlowHoldMs);
    expect(value.want).toBe("main");
  });

  it("falls back to direct video when even the small rung is slow", () => {
    const { value } = wish();
    value.setView(120);
    expect(value.slow(0)).toBe("direct");
    const slowMain = new FramesRungWish();
    expect(slowMain.slow(0)).toBe("small");
    expect(slowMain.slow(500)).toBe("direct");
  });

  it("keeps the small rung for a small tile after a slow hold ends", () => {
    const { value } = wish();
    value.slow(0);
    value.setView(120);
    value.tick(FRAMES_TUNING.rungSlowHoldMs);
    expect(value.want).toBe("small");
  });
});

/** A router over fake fan-outs: which link gets which rung, and which keyframes went out. */
function router() {
  const fans = new Map<FramesRung, Set<string>>([
    [0, new Set()],
    [1, new Set()],
  ]);
  const keyed = new Set<string>();
  const wanted: string[] = [];
  const value = new FramesRungRouter({
    add: (link, rung) => fans.get(rung)!.add(link),
    remove: (link, rung) => {
      fans.get(rung)!.delete(link);
      keyed.delete(`${link}:${rung}`);
    },
    waitingForKey: (link, rung) => !keyed.has(`${link}:${rung}`),
    onWanted: (rungs) => wanted.push([...rungs].sort().join(",")),
  });
  /** A keyframe of `rung` went out on every link that has it. */
  const key = (rung: FramesRung) => {
    for (const link of fans.get(rung)!) keyed.add(`${link}:${rung}`);
    value.settle();
  };
  const on = (rung: FramesRung) => [...fans.get(rung)!].sort();
  return { value, key, on, wanted };
}

describe("FramesRungRouter", () => {
  it("starts every link on the main rung", () => {
    const { value, on, wanted } = router();
    value.addLink("a");
    value.addLink("b");
    expect(on(0)).toEqual(["a", "b"]);
    expect(on(1)).toEqual([]);
    expect(wanted).toEqual(["0"]);
  });

  it("sends each link exactly the rung its receiver wants", () => {
    const { value, key, on } = router();
    value.addLink("a");
    value.addLink("b");
    key(0);
    value.setWant("b", [1]);
    key(1);
    expect(on(0)).toEqual(["a"]);
    expect(on(1)).toEqual(["b"]);
    expect(value.sending("b")).toEqual([1]);
  });

  it("keeps the old rung on a link until the new rung's keyframe went out there", () => {
    const { value, key, on } = router();
    value.addLink("a");
    key(0);
    value.setWant("a", [1]);
    expect(value.sending("a")).toEqual([0, 1]);
    // More main frames: still no small keyframe, so main keeps going.
    value.settle();
    expect(on(0)).toEqual(["a"]);
    key(1);
    expect(on(0)).toEqual([]);
    expect(value.sending("a")).toEqual([1]);
  });

  it("switches back to main the same way", () => {
    const { value, key } = router();
    value.addLink("a", [1]);
    key(1);
    value.setWant("a", [0]);
    expect(value.sending("a")).toEqual([0, 1]);
    key(0);
    expect(value.sending("a")).toEqual([0]);
  });

  it("gives a relay link every rung one of its children wants", () => {
    const { value, key, on, wanted } = router();
    value.addLink("relay");
    key(0);
    value.setWant("relay", framesRungsOfWant("both"));
    expect(on(0)).toEqual(["relay"]);
    expect(on(1)).toEqual(["relay"]);
    // Both are wanted, so main is not dropped once the small keyframe went out.
    key(1);
    expect(value.sending("relay")).toEqual([0, 1]);
    expect(wanted).toEqual(["0", "0,1"]);
  });

  it("drops a rung a relay no longer needs once the rest have keyframes", () => {
    const { value, key } = router();
    value.addLink("relay", [0, 1]);
    key(0);
    key(1);
    value.setWant("relay", [0]);
    expect(value.sending("relay")).toEqual([0]);
  });

  it("tells which rungs go out at all, old ones of a switch included", () => {
    const { value, key, wanted } = router();
    value.addLink("a");
    value.addLink("b");
    key(0);
    value.setWant("a", [1]);
    value.setWant("b", [1]);
    // Main keeps going until the small keyframe went out on both links.
    expect(wanted).toEqual(["0", "0,1"]);
    key(1);
    expect(wanted).toEqual(["0", "0,1", "1"]);
    value.setWant("a", [0]);
    value.removeLink("b");
    expect(wanted).toEqual(["0", "0,1", "1", "0,1"]);
    key(0);
    expect(wanted).toEqual(["0", "0,1", "1", "0,1", "0"]);
    expect([...value.wanted()]).toEqual([0]);
  });

  it("removes a closed link from every rung it was on", () => {
    const { value, on } = router();
    value.addLink("a");
    value.setWant("a", [1]);
    value.removeLink("a");
    expect(on(0)).toEqual([]);
    expect(on(1)).toEqual([]);
    expect(value.wanted().size).toBe(0);
  });

  it("moves every link off a rung that stopped at its source", () => {
    const { value, key, on, wanted } = router();
    value.addLink("small-only", [1]);
    value.addLink("both", [0, 1]);
    value.addLink("main", [0]);
    key(0);
    key(1);
    value.lost(1);
    expect(on(1)).toEqual([]);
    expect(on(0)).toEqual(["both", "main", "small-only"]);
    expect(value.sending("small-only")).toEqual([0]);
    expect(wanted.at(-1)).toBe("0");
    // A later want for the small rung starts it again.
    value.setWant("small-only", [1]);
    expect(wanted.at(-1)).toBe("0,1");
  });

  it("ignores wants for unknown links and empty wants", () => {
    const { value, on } = router();
    value.setWant("ghost", [1]);
    value.addLink("a");
    value.setWant("a", []);
    expect(on(1)).toEqual([]);
    expect(value.sending("a")).toEqual([0]);
  });
});

describe("FramesSmallRungSwitch", () => {
  function setup() {
    const calls: boolean[] = [];
    const value = new FramesSmallRungSwitch({ setSmall: (on) => calls.push(on) });
    return { value, calls };
  }

  it("opens the small rung as soon as it is wanted", () => {
    const { value, calls } = setup();
    value.setWanted(true, 0);
    value.setWanted(true, 10);
    expect(calls).toEqual([true]);
    expect(value.on).toBe(true);
  });

  it("closes it only after nobody wanted it for the linger time", () => {
    const { value, calls } = setup();
    value.setWanted(true, 0);
    value.setWanted(false, 1000);
    value.tick(1000 + FRAMES_TUNING.smallLingerMs - 1);
    expect(calls).toEqual([true]);
    value.tick(1000 + FRAMES_TUNING.smallLingerMs);
    expect(calls).toEqual([true, false]);
    expect(value.on).toBe(false);
  });

  it("keeps it open when wanted again within the linger time", () => {
    const { value, calls } = setup();
    value.setWanted(true, 0);
    value.setWanted(false, 1000);
    value.setWanted(true, 2000);
    value.tick(1000 + FRAMES_TUNING.smallLingerMs * 2);
    expect(calls).toEqual([true]);
  });

  it("opens it again after the encoder stopped it on its own", () => {
    const { value, calls } = setup();
    value.setWanted(true, 0);
    value.stopped();
    expect(value.on).toBe(false);
    value.setWanted(true, 10);
    expect(calls).toEqual([true, true]);
  });
});

describe("FramesRungGate", () => {
  it("takes the first keyframe of any rung on a fresh tile", () => {
    const gate = new FramesRungGate();
    gate.want(1);
    expect(gate.admit(0, false, 0)).toBe("drop");
    expect(gate.admit(0, true, 0)).toBe("switch");
    expect(gate.active).toBe(0);
  });

  it("shows the old rung until a keyframe of the wanted rung arrives, then only the new one", () => {
    const gate = new FramesRungGate();
    expect(gate.admit(0, true, 0)).toBe("switch");
    gate.want(1);
    expect(gate.admit(0, false, 10)).toBe("pass");
    // Deltas of the new rung cannot start the decoder.
    expect(gate.admit(1, false, 20)).toBe("drop");
    expect(gate.admit(0, false, 30)).toBe("pass");
    expect(gate.admit(1, true, 40)).toBe("switch");
    expect(gate.active).toBe(1);
    expect(gate.admit(0, false, 50)).toBe("drop");
    expect(gate.admit(0, true, 60)).toBe("drop");
    expect(gate.admit(1, false, 70)).toBe("pass");
  });

  it("takes another rung's keyframe once the shown rung went quiet", () => {
    const gate = new FramesRungGate();
    gate.want(1);
    gate.admit(1, true, 0);
    // The sender stopped the small rung; its links went back to main.
    expect(gate.admit(0, true, FRAMES_TUNING.rungIdleMs - 1)).toBe("drop");
    expect(gate.admit(0, true, FRAMES_TUNING.rungIdleMs)).toBe("switch");
    expect(gate.active).toBe(0);
  });
});
