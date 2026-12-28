import { describe, expect, it, vi } from "vitest";
import { parseMeetDcView } from "@/lib/rtc/session/meet-data-channel";
import { VIEW_HINT_TUNING } from "@/meet-core/src/meet-video-hints";
import { viewRegistryHarness } from "@/meet-core/src/test-utils/view-registry-harness";

function harness(dpr = 1) {
  return viewRegistryHarness({ dpr });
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

  it("caps a touch grid tile at 360p/15, never a featured one, and flags a letterboxed tile", () => {
    const { registry, sent, advance, state } = harness(2);
    state.touch = true;
    const grid = registry.register("ada", { featured: false });
    grid.update({ w: 183, h: 274 });
    const pinned = registry.register("bob", { featured: true, contain: true });
    pinned.update({ w: 390, h: 600 });
    advance(500);
    const last = (id: string) => sent.filter((entry) => entry.remoteId === id).at(-1)?.frame;
    expect(last("ada")).toMatchObject({ w: 183, h: 274, maxH: 360, maxFps: 15 });
    expect(last("ada")).not.toHaveProperty("contain");
    expect(last("bob")).toMatchObject({ feat: true, contain: true });
    expect(last("bob")).not.toHaveProperty("maxH");
    // The frame survives the wire: the sender reads the caps back.
    expect(parseMeetDcView(JSON.stringify(last("ada")))).toMatchObject({ maxH: 360, maxFps: 15 });
    // The pinned tile turns to fill (cover): the flag goes.
    pinned.setContain(false);
    advance(3_000);
    expect(last("bob")).not.toHaveProperty("contain");
  });

  it("caps a tile only partly in view at 180p/10, on any device", () => {
    const { registry, sent, advance } = harness(2);
    const tile = registry.register("ada", { featured: false });
    tile.update({ w: 160, h: 90, partial: true });
    advance(500);
    expect(sent.at(-1)?.frame).toMatchObject({ maxH: 180, maxFps: 10 });
    // A desktop grid tile fully in view has no cap.
    tile.update({ w: 640, h: 360 });
    advance(500);
    expect(sent.at(-1)?.frame).toMatchObject({ w: 640, h: 360 });
    expect(sent.at(-1)?.frame).not.toHaveProperty("maxH");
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

  it("repeats the current view to an open link every refresh period (heartbeat)", () => {
    const { registry, sent, advance } = harness();
    const tile = registry.register("ada", { featured: false });
    tile.update({ w: 640, h: 360 });
    registry.channelOpened("ada");
    expect(sent).toHaveLength(1);
    // Sent just now: nothing to repeat yet.
    registry.refresh();
    expect(sent).toHaveLength(1);
    advance(VIEW_HINT_TUNING.refreshMs);
    registry.refresh();
    expect(sent).toHaveLength(2);
    expect(sent.at(-1)?.frame).toEqual(sent[0]?.frame);
    // "Not shown" is repeated too, so the sender knows it is still current.
    tile.setInView(false);
    advance(VIEW_HINT_TUNING.downHoldMs);
    expect(sent.at(-1)?.frame).toEqual({ t: "view", v: 1, on: false });
    advance(VIEW_HINT_TUNING.refreshMs);
    registry.refresh();
    expect(sent.at(-1)?.frame).toEqual({ t: "view", v: 1, on: false });
    expect(sent).toHaveLength(4);
  });

  it("settle: every tile measures again once, shortly after a burst of changes", () => {
    const { registry, advance } = harness();
    const recheck = vi.fn();
    registry.register("ada", { featured: false, recheck });
    registry.register("bob", { featured: false, recheck });
    registry.settle();
    registry.settle();
    expect(recheck).not.toHaveBeenCalled();
    advance(300);
    expect(recheck).toHaveBeenCalledTimes(2);
  });

  it("tick: a beat every tick while the call settles, then one per refresh period", () => {
    const { registry, sent, advance } = harness();
    registry.register("ada", { featured: false }).update({ w: 640, h: 360 });
    // A channel opening settles the call.
    registry.channelOpened("ada");
    expect(sent).toHaveLength(1);
    for (let i = 0; i < 4; i += 1) {
      advance(VIEW_HINT_TUNING.settleTickMs);
      registry.tick();
    }
    expect(sent).toHaveLength(5);
    advance(VIEW_HINT_TUNING.settleMs);
    registry.tick();
    const settled = sent.length;
    for (let i = 0; i < 10; i += 1) {
      advance(VIEW_HINT_TUNING.settleTickMs);
      registry.tick();
    }
    expect(sent.length - settled).toBe(2);
  });

  it("sends a dropped view again once the channel opens", () => {
    const { registry, sent, advance, state } = harness();
    registry.channelOpened("ada");
    state.drop = true;
    const tile = registry.register("ada", { featured: false });
    tile.update({ w: 640, h: 360 });
    advance(VIEW_HINT_TUNING.refreshMs * 2);
    registry.refresh();
    expect(sent).toEqual([]);
    state.drop = false;
    registry.channelOpened("ada");
    expect(sent.at(-1)?.frame).toMatchObject({ on: true, w: 640, h: 360 });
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

  it("uses the largest element", () => {
    const { registry, sent, advance } = harness();
    const small = registry.register("ada", { featured: false });
    const large = registry.register("ada", { featured: false });
    small.update({ w: 160, h: 90 });
    large.update({ w: 640, h: 360 });
    advance(150);
    expect(sent.at(-1)?.frame).toMatchObject({ w: 640, h: 360 });
    large.unregister();
    advance(5_000);
    expect(sent.at(-1)?.frame).toMatchObject({ on: true, w: 160, h: 90 });
  });

  it("sends nothing while detached", () => {
    const { registry, sent, advance } = harness();
    registry.detach();
    const tile = registry.register("ada", { featured: false });
    tile.update({ w: 640, h: 360 });
    advance(1_000);
    expect(sent).toEqual([]);
  });

  it("does not count tiles left over from an earlier call in the viewer total", () => {
    const featuredFrame = (stale: boolean) => {
      const call = { remotePeers: 3, maxVideoProfile: "p720" as const };
      const { registry, sent, advance } = viewRegistryHarness({ call });
      if (stale) {
        const tiles = ["a", "b", "c"].map((id) => {
          registry.channelOpened(id);
          const tile = registry.register(id, { featured: false });
          tile.update({ w: 320, h: 180 });
          return tile;
        });
        advance(2_000);
        // Leaving the call detaches first, then the stage unmounts its tiles.
        registry.detach();
        for (const tile of tiles) tile.unregister();
        registry.attach({
          send: (remoteId, frame) => {
            sent.push({ remoteId, frame: { ...frame }, at: 0 });
          },
          call: () => call,
        });
      }
      call.remotePeers = 2;
      sent.length = 0;
      registry.channelOpened("d");
      registry.channelOpened("e");
      const d = registry.register("d", { featured: true });
      const e = registry.register("e", { featured: false });
      d.update({ w: 1280, h: 720 });
      e.update({ w: 320, h: 180 });
      advance(150);
      // The first frame, before the stale remotes could settle at "not shown".
      return sent.find((entry) => entry.remoteId === "d")?.frame;
    };
    const fresh = featuredFrame(false);
    expect(fresh).toMatchObject({ on: true, feat: true });
    expect(featuredFrame(true)).toEqual(fresh);
  });

  describe("not shown (#2464)", () => {
    const off = { t: "view", v: 1, on: false };

    it("reports nothing shown while the document is hidden, after the hold", () => {
      const { registry, sent, advance, state } = harness();
      const ada = registry.register("ada", { featured: false });
      const bob = registry.register("bob", { featured: false });
      ada.update({ w: 640, h: 360 });
      bob.update({ w: 320, h: 180 });
      advance(150);
      expect(sent).toHaveLength(2);

      // A quick tab switch costs nothing.
      state.hidden = true;
      registry.visibilityChanged();
      advance(1_000);
      state.hidden = false;
      registry.visibilityChanged();
      advance(5_000);
      expect(sent).toHaveLength(2);

      state.hidden = true;
      registry.visibilityChanged();
      advance(1_999);
      expect(sent).toHaveLength(2);
      advance(1);
      expect(sent.slice(2)).toEqual([
        { remoteId: "ada", frame: off, at: 8_150 },
        { remoteId: "bob", frame: off, at: 8_150 },
      ]);
      // A tile that grows while the tab is hidden is still not shown.
      ada.update({ w: 1280, h: 720 });
      advance(5_000);
      expect(sent).toHaveLength(4);
    });

    it("reports shown again at once when visible", () => {
      const { registry, sent, advance, state } = harness();
      const ada = registry.register("ada", { featured: false });
      ada.update({ w: 640, h: 360 });
      advance(150);
      state.hidden = true;
      registry.visibilityChanged();
      advance(2_000);
      expect(sent.at(-1)?.frame).toEqual(off);
      advance(1_000);

      // A paused link resumes at once: no up debounce after "off".
      state.hidden = false;
      registry.visibilityChanged();
      expect(sent).toHaveLength(3);
      expect(sent.at(-1)?.frame).toEqual({
        t: "view",
        v: 1,
        on: true,
        w: 640,
        h: 360,
        dpr: 1,
        feat: false,
      });
    });

    it("resumes a paused link when the receiver's dpr is outside the wire range", () => {
      // Browser zoom: 6 above the range, then 0.25 below it.
      for (const [dpr, wire] of [
        [6, 4],
        [0.25, 0.5],
      ] as const) {
        const { registry, sent, advance, state } = harness(dpr);
        const ada = registry.register("ada", { featured: false });
        ada.update({ w: 640, h: 360 });
        advance(150);
        state.hidden = true;
        registry.visibilityChanged();
        advance(2_000);
        expect(sent.at(-1)?.frame).toEqual(off);
        advance(1_000);
        state.hidden = false;
        registry.visibilityChanged();
        advance(150);
        const resume = sent.at(-1)?.frame;
        expect(resume).toMatchObject({ on: true, dpr: wire });
        // The sender's own validation accepts it, so the link cannot stay paused.
        expect(parseMeetDcView(JSON.stringify(resume))).toMatchObject({ on: true });
      }
    });

    it("reports not shown for a remote with no registered element", () => {
      const { registry, sent, advance } = harness();
      // Low data turns a tile into an avatar: it unregisters.
      const ada = registry.register("ada", { featured: false });
      ada.update({ w: 640, h: 360 });
      advance(150);
      ada.unregister();
      advance(1_999);
      expect(sent).toHaveLength(1);
      advance(1);
      expect(sent.at(-1)).toEqual({ remoteId: "ada", frame: off, at: 2_150 });

      // A channel opens to someone no tile shows: not shown, after the same hold.
      registry.channelOpened("bob");
      advance(1_999);
      expect(sent).toHaveLength(2);
      advance(1);
      expect(sent.at(-1)).toEqual({ remoteId: "bob", frame: off, at: 4_150 });

      // The tile comes back: shown again through the up path.
      const again = registry.register("ada", { featured: false });
      again.update({ w: 640, h: 360 });
      advance(150);
      expect(sent.at(-1)?.frame).toMatchObject({ on: true, w: 640, h: 360 });
    });

    it("reports a tile scrolled out of view as not shown, after the hold", () => {
      const { registry, sent, advance } = harness();
      const ada = registry.register("ada", { featured: false });
      ada.update({ w: 640, h: 360 });
      advance(150);
      expect(sent).toHaveLength(1);

      // A quick scroll past costs nothing.
      ada.setInView(false);
      advance(1_000);
      ada.setInView(true);
      advance(5_000);
      expect(sent).toHaveLength(1);

      ada.setInView(false);
      advance(VIEW_HINT_TUNING.downHoldMs - 1);
      expect(sent).toHaveLength(1);
      advance(1);
      expect(sent.at(-1)).toEqual({ remoteId: "ada", frame: off, at: 8_150 });
      advance(1_000);

      // Scrolled back: shown again at once (no up debounce after "off"), at its own size.
      ada.setInView(true);
      expect(sent).toHaveLength(3);
      expect(sent.at(-1)?.frame).toMatchObject({ on: true, w: 640, h: 360 });
    });

    it("keeps a remote shown while another of its tiles is in view or in picture-in-picture", () => {
      const { registry, sent, advance } = harness();
      const grid = registry.register("ada", { featured: false });
      const strip = registry.register("ada", { featured: false });
      grid.update({ w: 640, h: 360 });
      strip.update({ w: 160, h: 90 });
      advance(150);
      // The large tile scrolls away: the small one in view sets the size.
      grid.setInView(false);
      advance(2_000);
      expect(sent.at(-1)?.frame).toMatchObject({ on: true, w: 160, h: 90 });

      strip.setInView(false);
      strip.setPictureInPicture(true);
      advance(5_000);
      expect(sent.at(-1)?.frame).toMatchObject({ on: true });
      strip.setPictureInPicture(false);
      advance(2_000);
      expect(sent.at(-1)?.frame).toEqual(off);
    });

    it("a remote video in picture-in-picture counts as one small shown tile while the document is hidden", () => {
      const { registry, sent, advance, state } = harness(2);
      const ada = registry.register("ada", { featured: false });
      const bob = registry.register("bob", { featured: false });
      ada.update({ w: 1280, h: 720 });
      bob.update({ w: 1280, h: 720 });
      advance(150);
      ada.setPictureInPicture(true);
      state.hidden = true;
      registry.visibilityChanged();
      advance(2_000);
      const { w, h } = VIEW_HINT_TUNING.pictureInPictureTile;
      expect(sent.slice(2)).toEqual([
        {
          remoteId: "ada",
          frame: { t: "view", v: 1, on: true, w, h, dpr: 2, feat: false },
          at: 2_150,
        },
        { remoteId: "bob", frame: off, at: 2_150 },
      ]);
      // Leaving picture-in-picture while hidden: nothing is shown.
      ada.setPictureInPicture(false);
      advance(2_000);
      expect(sent.at(-1)).toEqual({ remoteId: "ada", frame: off, at: 4_150 });
    });
  });
});
