import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { setTrafficJitterSource } from "@/lib/traffic/jitter";
import {
  LIVE_ADAPTER_SOURCES,
  LIVE_SOURCES,
  liveSourceTier0Problem,
  type LiveAdapterSourceName,
  type LiveSourceDeclaration,
  type LiveSourceName,
} from "./sources";
import { useLivePull } from "./use-live-pull";
import { usePushBackupPoll } from "./use-push-backup-poll";

/**
 * One test of the client contract for every live source (Epic #2525, chunk
 * `live-conformance`). It loops `LIVE_SOURCES`, so a new source is held to the
 * contract the moment it is declared. Time is fake everywhere: nothing here
 * waits on a real clock, so a busy machine cannot make it fail.
 *
 * Contract, per source: a ring causes one pull; rings inside the coalescer gap
 * cause at most one more; the source declares a bell (at least one push type);
 * a source that can ring more than a few times a minute declares a gap above 0
 * (its pulls are JMAP POSTs that the request governor never delays). Per adapter
 * source: with push healthy no backup poll arms, when push goes down exactly one
 * arms at the declared interval, when it returns the poll stops, and a hidden tab
 * arms nothing before its jitter.
 */

/** Sources that ring on every comment, edit or reaction: the gap is their only brake. */
const HIGH_RATE: readonly LiveSourceName[] = ["ThreadEntry"];

function fakeHub(connected = true) {
  const rings = new Set<(states: Record<string, string>, accountId: string) => unknown>();
  const status = new Set<(connected: boolean) => void>();
  return {
    connected,
    types: [] as string[],
    subscribe(types: string[], listener: (states: Record<string, string>, id: string) => unknown) {
      this.types = types;
      rings.add(listener);
      return () => rings.delete(listener);
    },
    subscribeStatus(listener: (connected: boolean) => void) {
      status.add(listener);
      return () => status.delete(listener);
    },
    setConnected(next: boolean) {
      this.connected = next;
      for (const listener of status) listener(next);
    },
    async ring() {
      for (const listener of rings) await listener({ X: "s" }, "a");
    },
  };
}

const NAMES = Object.keys(LIVE_SOURCES) as LiveSourceName[];
const ADAPTER_NAMES = Object.keys(LIVE_ADAPTER_SOURCES) as LiveAdapterSourceName[];

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  setTrafficJitterSource(() => 0);
});

describe.each(NAMES)("live source %s", (name) => {
  const source = LIVE_SOURCES[name];

  it("has a bell: at least one push type, each a plain type name", () => {
    expect(source.pushTypes.length).toBeGreaterThan(0);
    for (const type of source.pushTypes) expect(type).toMatch(/^[A-Z][A-Za-z]+$/);
  });

  it("subscribes to exactly its declared push types", () => {
    const hub = fakeHub();
    renderHook(() => useLivePull(name, async () => true, { hub }));
    expect([...hub.types].sort()).toEqual([...source.pushTypes].sort());
  });

  it("declares a coalescing gap when it can ring often", () => {
    if (HIGH_RATE.includes(name)) expect(source.coalesce.minGapMs).toBeGreaterThan(0);
    expect(source.coalesce.minGapMs).toBeGreaterThanOrEqual(0);
  });

  it("declares its Tier 0 wake room, or none (#2982, #2983)", () => {
    expect(liveSourceTier0Problem(source)).toBeNull();
  });

  it("pulls once per ring, and rings inside the gap cost at most one more pull", async () => {
    vi.useFakeTimers();
    const hub = fakeHub();
    const pull = vi.fn(async () => true);
    const { unmount } = renderHook(() => useLivePull(name, pull, { hub }));

    await act(() => hub.ring());
    expect(pull).toHaveBeenCalledTimes(1);

    for (let i = 0; i < 20; i++) await act(() => hub.ring());
    const gap = source.coalesce.minGapMs;
    if (gap > 0) {
      expect(pull).toHaveBeenCalledTimes(1);
      await act(() => vi.advanceTimersByTimeAsync(gap));
      expect(pull).toHaveBeenCalledTimes(2);
      await act(() => vi.advanceTimersByTimeAsync(gap * 10));
      expect(pull).toHaveBeenCalledTimes(2);
    } else {
      expect(pull).toHaveBeenCalledTimes(21);
    }
    unmount();
  });

  it("stops listening and drops a pending pull on unmount", async () => {
    vi.useFakeTimers();
    const hub = fakeHub();
    const pull = vi.fn(async () => true);
    const { unmount } = renderHook(() => useLivePull(name, pull, { hub }));
    await act(() => hub.ring());
    await act(() => hub.ring());
    const calls = pull.mock.calls.length;
    unmount();
    await act(() => vi.advanceTimersByTimeAsync(60_000));
    await act(() => hub.ring());
    expect(pull).toHaveBeenCalledTimes(calls);
  });
});

describe.each(ADAPTER_NAMES)("live adapter source %s backup poll", (name) => {
  const { backup } = LIVE_ADAPTER_SOURCES[name];

  function mount(hub: ReturnType<typeof fakeHub>) {
    const target = { startPolling: vi.fn(), stopPolling: vi.fn() };
    const view = renderHook(() => usePushBackupPoll(target, backup.intervalMs, hub));
    return { target, ...view };
  }

  it("declares an interval that cannot hammer the server", () => {
    expect(backup.intervalMs).toBeGreaterThanOrEqual(3_000);
  });

  it("arms nothing while push is healthy", () => {
    vi.useFakeTimers();
    const { target } = mount(fakeHub(true));
    vi.advanceTimersByTime(backup.intervalMs * 5);
    expect(target.startPolling).not.toHaveBeenCalled();
  });

  it("arms exactly one poll when push goes down and stops it when push returns", () => {
    const hub = fakeHub(true);
    const { target } = mount(hub);
    act(() => hub.setConnected(false));
    expect(target.startPolling).toHaveBeenCalledTimes(1);
    expect(target.startPolling).toHaveBeenCalledWith(backup.intervalMs);
    act(() => hub.setConnected(true));
    expect(target.stopPolling).toHaveBeenCalled();
    expect(target.startPolling).toHaveBeenCalledTimes(1);
  });

  it("arms nothing in a hidden tab before its jitter has passed", () => {
    vi.useFakeTimers();
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    setTrafficJitterSource(() => 0.5);
    const { target } = mount(fakeHub(false));
    expect(target.startPolling).not.toHaveBeenCalled();
    vi.advanceTimersByTime(backup.intervalMs / 2 - 1);
    expect(target.startPolling).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(target.startPolling).toHaveBeenCalledTimes(1);
  });
});

describe("the declarations as a whole", () => {
  it("gives every adapter source its own seat", () => {
    const seats = ADAPTER_NAMES.map((name) => LIVE_ADAPTER_SOURCES[name].seatApp);
    expect(new Set(seats).size).toBe(seats.length);
  });

  it("lets no two sources claim the same push type", () => {
    // Two listeners on one type would pull twice per ring; share one source instead.
    // CalendarEvent is the one declared exception: the event sync and the invitations list read it.
    const seen = new Map<string, string>();
    const doubles: string[] = [];
    for (const name of NAMES) {
      for (const type of LIVE_SOURCES[name].pushTypes) {
        if (seen.has(type)) doubles.push(type);
        seen.set(type, name);
      }
    }
    expect(doubles).toEqual(["CalendarEvent"]);
  });
});

describe("the Tier 0 wake contract (#2982)", () => {
  const base: LiveSourceDeclaration = {
    pushTypes: ["Task"],
    coalesce: { minGapMs: 0 },
    tier0: { kind: "none" },
  };
  // The cast stands in for a declaration that slipped past the type, as a JS caller or a loose
  // spread could produce.
  const loose = (tier0: unknown) => ({ ...base, tier0 }) as LiveSourceDeclaration;

  it("fails a source with a Tier 0 wake and no tier0.wakeRoom", () => {
    expect(liveSourceTier0Problem(loose({ kind: "wake" }))).toMatch(/no tier0\.wakeRoom/);
    expect(liveSourceTier0Problem(loose({ kind: "content" }))).toMatch(/no tier0\.wakeRoom/);
  });

  it("fails an unknown wake room or kind, and a room on a source without a wake", () => {
    expect(liveSourceTier0Problem(loose({ kind: "wake", wakeRoom: "everyone" }))).toMatch(
      /not one of team, project, doc, meet, own/,
    );
    expect(liveSourceTier0Problem(loose({ kind: "ring" }))).not.toBeNull();
    expect(liveSourceTier0Problem(loose({ kind: "none", wakeRoom: "team" }))).not.toBeNull();
  });

  it("passes every declared room, a list of rooms, and no wake", () => {
    for (const wakeRoom of ["team", "project", "doc", "meet", "own"] as const) {
      expect(liveSourceTier0Problem({ ...base, tier0: { kind: "wake", wakeRoom } })).toBeNull();
    }
    expect(
      liveSourceTier0Problem({ ...base, tier0: { kind: "wake", wakeRoom: ["team", "project"] } }),
    ).toBeNull();
    expect(liveSourceTier0Problem({ ...base, tier0: { kind: "none" } })).toBeNull();
  });

  it("fails a source that declares no tier0, an empty list or a room twice (#2983)", () => {
    expect(liveSourceTier0Problem(loose(undefined))).toMatch(/no tier0/);
    expect(liveSourceTier0Problem(loose({ kind: "wake", wakeRoom: [] }))).toMatch(/no tier0/);
    expect(liveSourceTier0Problem(loose({ kind: "wake", wakeRoom: ["team", "team"] }))).toMatch(
      /twice/,
    );
    expect(liveSourceTier0Problem(loose({ kind: "wake", wakeRoom: ["team", "all"] }))).toMatch(
      /not one of/,
    );
  });
});
