// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { MEET_VIEW_TILE_ATTR, meetViewTiles } from "@/meet-core/src/meet-visible-share";
import { VIEW_HINT_TUNING } from "@/meet-core/src/meet-video-hints";
import { viewRegistryHarness } from "@/meet-core/src/test-utils/view-registry-harness";
import { setRtcDebugEnabled } from "@/lib/rtc/debug";

const node = (connected = true) => ({ isConnected: connected }) as unknown as Element;

/** The stability runs' freeze: a tile on screen while the registry says "not shown". */
describe("view registry DOM check", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    setRtcDebugEnabled(false);
  });

  it("turns a remote on whose tile is on screen while its element says out of view, and says why", () => {
    // The evidence line is for the Meet debug flag only.
    setRtcDebugEnabled(true);
    const log = vi.spyOn(console, "info").mockImplementation(() => {});
    const { registry, sent, advance, state } = viewRegistryHarness();
    const stale = node(false);
    const tile = registry.register("ada", { featured: false, node: () => stale });
    tile.update({ w: 183, h: 275 });
    // The element's observers said it scrolled away and its re-check agrees
    // (it measures a node no longer in the page): "not shown" goes out.
    tile.setInView(false);
    registry.channelOpened("ada");
    advance(VIEW_HINT_TUNING.downHoldMs + VIEW_HINT_TUNING.minIntervalMs);
    expect(sent.at(-1)?.frame).toMatchObject({ on: false });

    // The page shows ada's tile, two thirds on screen.
    const shown = node();
    state.tiles.ada = [{ node: shown, share: 0.66, w: 183, h: 275 }];
    registry.refresh();
    advance(VIEW_HINT_TUNING.upDebounceMs + VIEW_HINT_TUNING.minIntervalMs);
    expect(sent.at(-1)?.frame).toMatchObject({ on: true, w: 183, h: 275 });
    expect(log).toHaveBeenCalledWith(
      "[meet] view DOM check: ada tile on screen (share 0.66) but reported not shown;" +
        " registered: {in view false, same node false, in page false}",
    );
    // Once per episode: the next beats stay quiet while it holds.
    advance(VIEW_HINT_TUNING.refreshMs);
    registry.refresh();
    expect(log).toHaveBeenCalledTimes(1);

    // Scrolled away for real: "not shown" again after the hold.
    state.tiles.ada = [{ node: shown, share: 0, w: 183, h: 275 }];
    registry.refresh();
    advance(VIEW_HINT_TUNING.downHoldMs + VIEW_HINT_TUNING.minIntervalMs);
    expect(sent.at(-1)?.frame).toMatchObject({ on: false });
  });

  it("turns on a remote whose tile on screen never registered", () => {
    setRtcDebugEnabled(true);
    const log = vi.spyOn(console, "info").mockImplementation(() => {});
    const { registry, sent, advance, state } = viewRegistryHarness();
    registry.channelOpened("bob");
    advance(VIEW_HINT_TUNING.downHoldMs + VIEW_HINT_TUNING.minIntervalMs);
    expect(sent.at(-1)?.frame).toMatchObject({ on: false });
    state.tiles.bob = [{ node: node(), share: 1, w: 183, h: 275 }];
    registry.refresh();
    advance(VIEW_HINT_TUNING.upDebounceMs + VIEW_HINT_TUNING.minIntervalMs);
    expect(sent.at(-1)?.frame).toMatchObject({ on: true, w: 183, h: 275 });
    expect(log.mock.calls.at(-1)?.[0]).toContain("registered: none");
  });

  it("turns the tile on without a log line when the Meet debug flag is off", () => {
    const log = vi.spyOn(console, "info").mockImplementation(() => {});
    const { registry, sent, advance, state } = viewRegistryHarness();
    registry.channelOpened("bob");
    advance(VIEW_HINT_TUNING.downHoldMs + VIEW_HINT_TUNING.minIntervalMs);
    state.tiles.bob = [{ node: node(), share: 1, w: 183, h: 275 }];
    registry.refresh();
    advance(VIEW_HINT_TUNING.upDebounceMs + VIEW_HINT_TUNING.minIntervalMs);
    expect(sent.at(-1)?.frame).toMatchObject({ on: true, w: 183, h: 275 });
    expect(log).not.toHaveBeenCalled();
  });

  it("leaves a remote alone that a registered element reports, and a hidden page", () => {
    const log = vi.spyOn(console, "info").mockImplementation(() => {});
    const { registry, sent, advance, state } = viewRegistryHarness();
    const tile = registry.register("ada", { featured: false });
    tile.update({ w: 160, h: 90 });
    registry.channelOpened("ada");
    state.tiles.ada = [{ node: node(), share: 1, w: 640, h: 360 }];
    registry.refresh();
    advance(VIEW_HINT_TUNING.upDebounceMs + VIEW_HINT_TUNING.minIntervalMs);
    // The element's own size, not the DOM tile's.
    expect(sent.at(-1)?.frame).toMatchObject({ on: true, w: 160, h: 90 });

    state.hidden = true;
    tile.setInView(false);
    registry.refresh();
    advance(VIEW_HINT_TUNING.downHoldMs + VIEW_HINT_TUNING.minIntervalMs);
    expect(sent.at(-1)?.frame).toMatchObject({ on: false });
    expect(log).not.toHaveBeenCalled();
  });
});

describe("meetViewTiles", () => {
  afterEach(() => {
    document.body.replaceChildren();
    vi.restoreAllMocks();
  });

  it("finds the page's tiles of a remote with their share on screen", () => {
    const rect = (top: number) =>
      ({ left: 0, top, right: 200, bottom: top + 300, width: 200, height: 300 }) as DOMRect;
    const make = (id: string, top: number) => {
      const el = document.createElement("div");
      el.setAttribute(MEET_VIEW_TILE_ATTR, id);
      vi.spyOn(el, "getBoundingClientRect").mockReturnValue(rect(top));
      document.body.append(el);
      return el;
    };
    const inView = make("ada", 0);
    const below = make("ada", window.innerHeight + 10);
    make("bob", 0);
    const tiles = meetViewTiles("ada");
    expect(tiles.map((t) => [t.node, t.share, t.w, t.h])).toEqual([
      [inView, 1, 200, 300],
      [below, 0, 200, 300],
    ]);
    expect(meetViewTiles("carol")).toEqual([]);
  });
});

describe("a tile back in view", () => {
  it("goes out at once after 'not shown': no debounce, no rate limit", () => {
    const { registry, sent, advance } = viewRegistryHarness();
    const tile = registry.register("ada", { featured: false });
    tile.update({ w: 183, h: 275 });
    registry.channelOpened("ada");
    tile.setInView(false);
    advance(VIEW_HINT_TUNING.downHoldMs);
    expect(sent.at(-1)?.frame).toMatchObject({ on: false });
    // A heartbeat just went out: the rate limit would hold the next frame.
    registry.refresh();
    const at = sent.at(-1)?.at;
    tile.setInView(true);
    expect(sent.at(-1)).toMatchObject({ at, frame: { on: true, w: 183, h: 275 } });
  });
});
