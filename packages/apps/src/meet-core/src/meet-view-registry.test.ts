import { describe, expect, it } from "vitest";
import { MeetViewRegistry } from "@/meet-core/src/meet-view-registry";

/** Manual clock and timers: nothing here waits for real time. */
function harness(dpr = 1) {
  let now = 0;
  let nextId = 1;
  const timers = new Map<number, { at: number; fn: () => void }>();
  const sent: Array<{ remoteId: string; frame: Record<string, unknown>; at: number }> = [];
  const state = { dpr };
  const registry = new MeetViewRegistry({
    now: () => now,
    setTimeout: (fn, ms) => {
      const id = nextId++;
      timers.set(id, { at: now + ms, fn });
      return id;
    },
    clearTimeout: (id) => {
      timers.delete(id as number);
    },
    dpr: () => state.dpr,
  });
  registry.attach({
    send: (remoteId, frame) => sent.push({ remoteId, frame: { ...frame }, at: now }),
  });
  const advance = (ms: number) => {
    const end = now + ms;
    for (;;) {
      const due = [...timers.entries()]
        .filter(([, timer]) => timer.at <= end)
        .sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) break;
      timers.delete(due[0]);
      now = due[1].at;
      due[1].fn();
    }
    now = end;
  };
  return { registry, sent, advance, state };
}

describe("MeetViewRegistry", () => {
  it("sends a step up after the short debounce", () => {
    const { registry, sent, advance } = harness();
    const tile = registry.register("ada", { featured: false });
    tile.update({ w: 200, h: 112 });
    advance(100);
    // A resize burst restarts the debounce; only the settled size goes out.
    tile.update({ w: 640, h: 360 });
    advance(149);
    expect(sent).toEqual([]);
    advance(1);
    expect(sent).toEqual([
      {
        remoteId: "ada",
        frame: { t: "view", v: 1, on: true, w: 640, h: 360, dpr: 1, feat: false },
        at: 250,
      },
    ]);
    // A higher rung right after a send waits out the four-per-second limit.
    tile.update({ w: 1280, h: 720 });
    advance(250);
    expect(sent.at(-1)?.frame).toMatchObject({ w: 1280, h: 720 });
    expect(sent.at(-1)?.at).toBe(500);
  });

  it("sends a step down only after the hold", () => {
    const { registry, sent, advance } = harness();
    const tile = registry.register("ada", { featured: false });
    tile.update({ w: 1280, h: 720 });
    advance(150);
    expect(sent).toHaveLength(1);

    tile.update({ w: 200, h: 112 });
    advance(1_999);
    expect(sent).toHaveLength(1);
    advance(1);
    expect(sent).toHaveLength(2);
    expect(sent.at(-1)?.frame).toMatchObject({ w: 200, h: 112 });

    // A short dip that comes back before the hold ends sends nothing.
    tile.update({ w: 1280, h: 720 });
    advance(250);
    expect(sent).toHaveLength(3);
    tile.update({ w: 200, h: 112 });
    advance(1_000);
    tile.update({ w: 1280, h: 720 });
    advance(5_000);
    expect(sent).toHaveLength(3);
  });

  it("ignores a size change inside the band", () => {
    const { registry, sent, advance } = harness();
    const tile = registry.register("ada", { featured: false });
    tile.update({ w: 640, h: 360 });
    advance(150);
    expect(sent).toHaveLength(1);
    // Same rung and same frame rate cap: nothing to tell the sender.
    tile.update({ w: 660, h: 371 });
    tile.update({ w: 600, h: 338 });
    advance(5_000);
    expect(sent).toHaveLength(1);
  });

  it("sends at most four frames per second per connection", () => {
    const { registry, sent, advance } = harness();
    const ada = registry.register("ada", { featured: false });
    const bob = registry.register("bob", { featured: false });
    // Each step up settles for 150 ms, then the next one starts.
    const sizes = [
      [200, 112],
      [480, 270],
      [640, 360],
      [960, 540],
      [1280, 720],
      [1600, 900],
    ];
    for (const [w, h] of sizes) {
      ada.update({ w: w ?? 0, h: h ?? 0 });
      bob.update({ w: w ?? 0, h: h ?? 0 });
      advance(150);
    }
    advance(2_000);
    for (const remoteId of ["ada", "bob"]) {
      const times = sent.filter((entry) => entry.remoteId === remoteId).map((entry) => entry.at);
      for (let i = 1; i < times.length; i += 1) {
        expect((times[i] ?? 0) - (times[i - 1] ?? 0)).toBeGreaterThanOrEqual(250);
      }
      // The last state still arrives.
      expect(sent.filter((entry) => entry.remoteId === remoteId).at(-1)?.frame).toMatchObject({
        w: 1280,
        h: 720,
      });
    }
  });

  it("steps down only when 0.85 times the need is at most 0.9 times the lower rung", () => {
    const { registry, sent, advance } = harness();
    const tile = registry.register("ada", { featured: false });
    tile.update({ w: 640, h: 360 });
    advance(150);
    // 0.85 × 300 = 255 maps to the 270 rung, but 255 > 0.9 × 270 = 243: stay on 360.
    tile.update({ w: 534, h: 300 });
    advance(5_000);
    expect(sent).toHaveLength(1);
    // 0.85 × 285 = 242 ≤ 243: step down after the hold.
    tile.update({ w: 507, h: 285 });
    advance(2_000);
    expect(sent).toHaveLength(2);
    expect(sent.at(-1)?.frame).toMatchObject({ w: 507, h: 285 });
    // Stepping up again needs only 0.85 × need > 270.
    tile.update({ w: 568, h: 319 });
    advance(250);
    expect(sent).toHaveLength(3);
  });

  it("clamps dpr and size into the wire ranges before sending", () => {
    const { registry, sent, advance, state } = harness(6);
    const tile = registry.register("ada", { featured: false });
    tile.update({ w: 12_000.6, h: 9_000.2 });
    advance(150);
    expect(sent.at(-1)?.frame).toEqual({
      t: "view",
      v: 1,
      on: true,
      w: 8192,
      h: 8192,
      dpr: 4,
      feat: false,
    });
    state.dpr = 0.25;
    const other = registry.register("bob", { featured: false });
    other.update({ w: 0.4, h: 300.6 });
    advance(150);
    expect(sent.at(-1)?.frame).toMatchObject({ w: 1, h: 301, dpr: 0.5 });
    state.dpr = Number.NaN;
    const third = registry.register("cy", { featured: false });
    third.update({ w: 320, h: 180 });
    advance(150);
    expect(sent.at(-1)?.frame).toMatchObject({ dpr: 1 });
  });

  it("keeps the last size when an element measures zero", () => {
    const { registry, sent, advance } = harness();
    // No size sent yet: a zero element reports 1 × 1, so the link is still described.
    const fresh = registry.register("bob", { featured: false });
    fresh.update({ w: 0, h: 0 });
    advance(150);
    expect(sent.at(-1)?.frame).toMatchObject({ w: 1, h: 1 });

    const tile = registry.register("ada", { featured: false });
    tile.update({ w: 640, h: 360 });
    advance(150);
    const count = sent.length;
    // A layout transition measures 0 × 360: no new size, no frame.
    tile.update({ w: 0, h: 360 });
    advance(5_000);
    expect(sent).toHaveLength(count);
  });

  it("re-sends the current view when the data channel opens", () => {
    const { registry, sent, advance } = harness();
    const tile = registry.register("ada", { featured: false });
    tile.update({ w: 640, h: 360 });
    advance(150);
    expect(sent).toHaveLength(1);
    // A reconnect opens a fresh channel: the view goes out at once, without debounce.
    advance(50);
    registry.channelOpened("ada");
    expect(sent).toHaveLength(2);
    expect(sent.at(-1)?.frame).toMatchObject({ w: 640, h: 360 });

    // No element yet when the channel opens: the first registration is sent as new.
    registry.channelOpened("bob");
    expect(sent).toHaveLength(2);
    const bob = registry.register("bob", { featured: false });
    bob.update({ w: 640, h: 360 });
    advance(150);
    expect(sent.at(-1)).toMatchObject({ remoteId: "bob" });
  });

  it("uses the largest element and never reports a remote as not shown", () => {
    const { registry, sent, advance } = harness();
    const small = registry.register("ada", { featured: false });
    const large = registry.register("ada", { featured: false });
    small.update({ w: 160, h: 90 });
    large.update({ w: 640, h: 360 });
    advance(150);
    expect(sent.at(-1)?.frame).toMatchObject({ w: 640, h: 360 });
    large.unregister();
    small.unregister();
    advance(5_000);
    expect(sent.every((entry) => entry.frame.on === true)).toBe(true);
  });

  it("sends nothing while detached", () => {
    const { registry, sent, advance } = harness();
    registry.detach();
    const tile = registry.register("ada", { featured: false });
    tile.update({ w: 640, h: 360 });
    advance(1_000);
    expect(sent).toEqual([]);
  });
});
