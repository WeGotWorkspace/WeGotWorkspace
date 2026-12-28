import "fake-indexeddb/auto";
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  TEAM_AVAILABILITY_TICK_MS,
  useTeamAvailability,
  type TeamAvailabilitySource,
  type UseTeamAvailabilityArgs,
} from "@/calendar-core/src/use-team-availability";
import { CALENDAR_VIEW_PREFS_STORAGE_KEY } from "@/calendar-core/src/calendar-view-prefs";
import { CALENDAR_BACKGROUND_POLL_MS } from "@/calendar-core/src/calendar-refresh";
import { offlineAccountKeyFromUsername, offlineDbForAccount } from "@/lib/offline/core/offline-db";
import {
  readAvailabilityWeeks,
  writeAvailabilityWeeks,
  writeCachedTeamMembers,
} from "@/lib/offline/calendars/availability-cache";
import type {
  JmapTeamMember,
  JmapTeamMemberGetAvailabilityArgs,
} from "@/lib/jmap-client/availability/types";

vi.mock("@/lib/offline/calendars/availability-cache", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/offline/calendars/availability-cache")>();
  return { ...actual, writeCachedTeamMembers: vi.fn(actual.writeCachedTeamMembers) };
});

const viewer = "viewer";
// Wednesday 11 Nov 2026, 08:00 UTC.
const NOW = Date.parse("2026-11-11T08:00:00Z");

const member = (id: string, version = "v1", isSelf = false): JmapTeamMember => ({
  id,
  name: id[0]!.toUpperCase() + id.slice(1),
  isSelf,
  version,
});

function fakeSource(initial: JmapTeamMember[]) {
  let list = initial;
  let state = "s1";
  const getAvailability = vi.fn(async (args: JmapTeamMemberGetAvailabilityArgs) => ({
    list: args.ids.map((id) => ({
      id,
      complete: id !== "carol",
      periods: [
        {
          start: args.utcStart.replace("T00:00:00Z", "T09:00:00"),
          timeZone: "Europe/Amsterdam",
          duration: "PT1H",
          showWithoutTime: false,
        },
      ],
    })),
    notFound: [],
  }));
  const source = {
    getTeamMembers: vi.fn(async () => ({ state, list, notFound: [] })),
    getAvailability,
  } satisfies TeamAvailabilitySource;
  return {
    source,
    getAvailability,
    setMembers(next: JmapTeamMember[], nextState: string) {
      list = next;
      state = nextState;
    },
  };
}

async function resetDb() {
  const db = offlineDbForAccount(offlineAccountKeyFromUsername(viewer));
  await db.table("calendars_availability").clear();
  await db.table("calendars_team_members").clear();
  await db.meta.delete("calendars:teamMembers:state");
}

function shown(ids: string[]) {
  window.localStorage.setItem(
    CALENDAR_VIEW_PREFS_STORAGE_KEY,
    JSON.stringify({ shownAvailabilityIds: ids }),
  );
}

function renderAvailability(
  initial: Partial<UseTeamAvailabilityArgs> & { source?: TeamAvailabilitySource },
) {
  return renderHook((props: Partial<UseTeamAvailabilityArgs>) =>
    useTeamAvailability({
      viewer,
      view: "week",
      anchor: "2026-11-11",
      online: true,
      now: () => NOW,
      ...initial,
      ...props,
    }),
  );
}

describe("useTeamAvailability", () => {
  beforeEach(async () => {
    window.localStorage.clear();
    vi.mocked(writeCachedTeamMembers).mockClear();
    await resetDb();
  });

  it("keeps its own 60-second tick, separate from the 10-second calendar poll", () => {
    expect(TEAM_AVAILABILITY_TICK_MS).toBe(60_000);
    expect(CALENDAR_BACKGROUND_POLL_MS).toBe(10_000);
  });

  it("lists teammates hidden by default and fetches nobody", async () => {
    const { source, getAvailability } = fakeSource([member("alice"), member("me", "v1", true)]);
    const { result } = renderAvailability({ source });
    await waitFor(() => expect(result.current.members).not.toBeNull());
    expect(result.current.members!.map((entry) => entry.id)).toEqual(["me", "alice"]);
    expect(result.current.shownIds.size).toBe(0);
    expect(getAvailability).not.toHaveBeenCalled();
    expect(result.current.overlayEvents.size).toBe(0);
  });

  it("fetches only ticked teammates, the weeks in view plus the prefetch window", async () => {
    shown(["alice"]);
    const { source, getAvailability } = fakeSource([member("alice"), member("bob")]);
    const { result } = renderAvailability({ source });
    await waitFor(() => expect(result.current.overlayEvents.size).toBeGreaterThan(0));
    const calls = getAvailability.mock.calls.map(([args]) => args);
    expect(calls.every((args) => args.ids.join() === "alice")).toBe(true);
    // Visible week (9 Nov, padded) and current week + 4 merge into one run.
    expect(calls[0]).toMatchObject({
      utcStart: "2026-11-02T00:00:00Z",
      utcEnd: "2026-12-14T00:00:00Z",
    });
  });

  it("gives colliding teammates distinct colours that ticking never changes", async () => {
    // ada, grace and member share the violet avatar colour; alan is sky.
    shown(["ada", "grace", "member"]);
    const team = ["member", "grace", "alan", "ada"].map((id) => member(id));
    const { source } = fakeSource(team);
    const { result } = renderAvailability({ source });
    await waitFor(() => expect(result.current.overlayEvents.size).toBeGreaterThan(0));
    const before = new Map(result.current.colors);
    expect(new Set(before.values()).size).toBe(4);
    expect(before.get("ada")).toBe("violet");

    act(() => result.current.toggleShown("ada"));
    await waitFor(() => expect(result.current.shownIds.has("ada")).toBe(false));
    expect(new Map(result.current.colors)).toEqual(before);
    const graceBlock = [...result.current.overlayEvents.values()].find(
      (event) => event.calendarId === "availability:grace",
    );
    expect(graceBlock?.data.color).toBe("#f43f5e");
  });

  it("shows or hides several teammates at once and remembers it", async () => {
    shown(["ada", "gone"]);
    const { source } = fakeSource(["ada", "alan", "grace"].map((id) => member(id)));
    const { result } = renderAvailability({ source });
    await waitFor(() => expect(result.current.members).not.toBeNull());
    act(() => result.current.setShown(["ada", "alan", "grace"], true));
    expect([...result.current.shownIds].sort()).toEqual(["ada", "alan", "gone", "grace"]);
    act(() => result.current.setShown(["ada", "alan", "grace"], false));
    expect([...result.current.shownIds]).toEqual(["gone"]);
    expect(JSON.parse(window.localStorage.getItem(CALENDAR_VIEW_PREFS_STORAGE_KEY)!)).toMatchObject(
      { shownAvailabilityIds: ["gone"] },
    );
  });

  it("fetches the visible range at once when ticking a teammate", async () => {
    const { source, getAvailability } = fakeSource([member("alice")]);
    const { result } = renderAvailability({ source });
    await waitFor(() => expect(result.current.members).not.toBeNull());
    act(() => result.current.toggleShown("alice"));
    await waitFor(() => expect(getAvailability).toHaveBeenCalledTimes(1));
    expect(getAvailability.mock.calls[0]![0]).toMatchObject({
      ids: ["alice"],
      utcStart: "2026-11-02T00:00:00Z",
      utcEnd: "2026-11-23T00:00:00Z",
    });
    expect(JSON.parse(window.localStorage.getItem(CALENDAR_VIEW_PREFS_STORAGE_KEY)!)).toMatchObject(
      {
        shownAvailabilityIds: ["alice"],
      },
    );
  });

  it("a jump to next year fetches at once, in one call per batch", async () => {
    const twelve = Array.from({ length: 12 }, (_, index) => member(`user${index + 10}`));
    shown(twelve.map((entry) => entry.id));
    const { source, getAvailability } = fakeSource(twelve);
    const { result, rerender } = renderAvailability({ source });
    await waitFor(() => expect(result.current.overlayEvents.size).toBeGreaterThan(0));
    getAvailability.mockClear();
    rerender({ view: "year", anchor: "2027-06-01" });
    await waitFor(() => expect(getAvailability).toHaveBeenCalledTimes(2));
    for (const [args] of getAvailability.mock.calls) {
      expect(args.utcStart).toBe("2026-12-28T00:00:00Z");
      expect(args.utcEnd).toBe("2028-01-03T00:00:00Z");
    }
    expect(getAvailability.mock.calls.flatMap(([args]) => args.ids)).toHaveLength(12);
  });

  it("re-checks the team list, the view and the prefetch window on every tick", async () => {
    shown(["alice"]);
    const { source, getAvailability } = fakeSource([member("alice")]);
    // A short tick stands in for the 60 seconds asserted above.
    const { result } = renderAvailability({ source, tickMs: 150 });
    await waitFor(() => expect(result.current.overlayEvents.size).toBeGreaterThan(0));
    const before = getAvailability.mock.calls.length;
    await waitFor(() => expect(source.getTeamMembers).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(getAvailability.mock.calls.length).toBeGreaterThan(before));
    expect(getAvailability.mock.calls.at(-1)![0]).toMatchObject({
      utcStart: "2026-11-02T00:00:00Z",
      utcEnd: "2026-12-14T00:00:00Z",
    });
  });

  it("drops a teammate's cached weeks when their version changes on the tick", async () => {
    shown(["alice"]);
    await writeCachedTeamMembers(viewer, { state: "s1", list: [member("alice")] });
    await writeAvailabilityWeeks(viewer, [
      {
        username: "alice",
        weekStart: "2027-03-01",
        periods: [
          {
            start: "2027-03-02T09:00:00",
            timeZone: null,
            duration: "PT1H",
            showWithoutTime: false,
            title: "Secret",
          },
        ],
        complete: true,
        version: "v1",
        fetchedAt: NOW,
      },
    ]);
    const fake = fakeSource([member("alice")]);
    const { result } = renderAvailability({ source: fake.source, tickMs: 150 });
    await waitFor(() => expect(result.current.overlayEvents.size).toBeGreaterThan(0));
    expect(await readAvailabilityWeeks(viewer, ["alice"], ["2027-03-01"])).toHaveLength(1);
    fake.setMembers([member("alice", "v2")], "s2");
    await waitFor(async () =>
      expect(await readAvailabilityWeeks(viewer, ["alice"], ["2027-03-01"])).toEqual([]),
    );
  });

  it("paints no old-version week that answers while the new team list is being written", async () => {
    shown(["alice"]);
    await writeCachedTeamMembers(viewer, { state: "s1", list: [member("alice")] });
    const fake = fakeSource([member("alice", "v2")]);
    fake.setMembers([member("alice", "v2")], "s2");
    const answer = fake.getAvailability.getMockImplementation()!;
    let releaseOld!: () => void;
    const oldGate = new Promise<void>((resolve) => (releaseOld = resolve));
    // The first call is the visible-week fetch at v1; the follow-up at v2 never returns.
    fake.getAvailability.mockImplementationOnce(async (args) => {
      await oldGate;
      return answer(args);
    });
    fake.getAvailability.mockImplementation(() => new Promise(() => undefined));
    let releaseWrite!: () => void;
    const writeGate = new Promise<void>((resolve) => (releaseWrite = resolve));
    const realWrite = vi.mocked(writeCachedTeamMembers).getMockImplementation()!;
    vi.mocked(writeCachedTeamMembers).mockImplementationOnce(async (...args) => {
      await writeGate;
      return realWrite(...args);
    });
    const { result } = renderAvailability({ source: fake.source });
    await waitFor(() => expect(fake.getAvailability).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(writeCachedTeamMembers).toHaveBeenCalledTimes(2));
    releaseOld();
    await settle(50);
    releaseWrite();
    await settle(100);
    expect(result.current.overlayEvents.size).toBe(0);
  });

  it("a cross-week period stays busy offline, and the notice says what is missing", async () => {
    shown(["alice"]);
    await writeCachedTeamMembers(viewer, { state: "s1", list: [member("alice")] });
    await writeAvailabilityWeeks(viewer, [
      {
        username: "alice",
        weekStart: "2026-11-16",
        periods: [
          {
            start: "2026-11-15T22:00:00Z",
            timeZone: null,
            duration: "PT4H",
            showWithoutTime: false,
          },
        ],
        complete: true,
        version: "v1",
        fetchedAt: NOW - 5 * 60 * 1000,
      },
    ]);
    const { source, getAvailability } = fakeSource([member("alice")]);
    const { result } = renderAvailability({ source, online: false, anchor: "2026-11-18" });
    await waitFor(() => expect(result.current.overlayEvents.size).toBe(1));
    expect(getAvailability).not.toHaveBeenCalled();
    expect(source.getTeamMembers).not.toHaveBeenCalled();
    // The week of 16 Nov needs 9, 16 and 23 Nov; only 16 Nov is cached.
    expect(result.current.coverage).toEqual({
      oldestFetchedAt: NOW - 5 * 60 * 1000,
      uncachedWeeks: true,
    });
  });

  it("marks a teammate whose weeks came back incomplete", async () => {
    shown(["carol", "alice"]);
    const { source } = fakeSource([member("alice"), member("carol")]);
    const { result } = renderAvailability({ source });
    await waitFor(() => expect(result.current.incompleteIds.has("carol")).toBe(true));
    expect(result.current.incompleteIds.has("alice")).toBe(false);
  });

  it("shows no section when the server lacks the capability", async () => {
    const source: TeamAvailabilitySource = {
      getTeamMembers: vi.fn(async () => null),
      getAvailability: vi.fn(),
    };
    const { result } = renderAvailability({ source });
    await waitFor(() => expect(source.getTeamMembers).toHaveBeenCalled());
    expect(result.current.members).toBeNull();
  });
});

/** A push hub whose rings and health the test drives; records which types were subscribed. */
function fakePushHub(connected: boolean) {
  const status = new Set<(connected: boolean) => void>();
  const listeners = new Map<string, () => Promise<boolean | void> | boolean | void>();
  return {
    connected,
    subscribe: vi.fn(
      (types: string[], listener: () => Promise<boolean | void> | boolean | void) => {
        const key = types.join(",");
        listeners.set(key, listener);
        return () => listeners.delete(key);
      },
    ),
    subscribeStatus(listener: (connected: boolean) => void) {
      status.add(listener);
      return () => {
        status.delete(listener);
      };
    },
    setConnected(next: boolean) {
      this.connected = next;
      for (const listener of status) listener(next);
    },
    subscribedTypes: () => [...listeners.keys()],
    async ring() {
      return listeners.get("TeamAvailability")?.();
    },
  };
}

function servingSource(initial: JmapTeamMember[], pushServed = true) {
  const fake = fakeSource(initial);
  return { ...fake, source: { ...fake.source, pushServed: () => pushServed } };
}

const settle = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe("useTeamAvailability push doorbell (#2520)", () => {
  beforeEach(async () => {
    window.localStorage.clear();
    await resetDb();
  });

  it("subscribes to TeamAvailability only while someone is ticked", async () => {
    const hub = fakePushHub(true);
    const { source } = servingSource([member("alice")]);
    const { result } = renderAvailability({ source, pushHub: hub });
    await waitFor(() => expect(result.current.members).not.toBeNull());
    expect(hub.subscribedTypes()).toEqual([]);

    act(() => result.current.toggleShown("alice"));
    await waitFor(() => expect(hub.subscribedTypes()).toEqual(["TeamAvailability"]));

    act(() => result.current.toggleShown("alice"));
    await waitFor(() => expect(hub.subscribedTypes()).toEqual([]));
  });

  it("runs no timer while push is healthy and pulls once per ring", async () => {
    shown(["alice"]);
    const hub = fakePushHub(true);
    const { source, getAvailability } = servingSource([member("alice")]);
    renderAvailability({ source, pushHub: hub, tickMs: 100 });
    await waitFor(() => expect(getAvailability).toHaveBeenCalled());
    await waitFor(() => expect(hub.subscribedTypes()).toEqual(["TeamAvailability"]));
    const members = source.getTeamMembers.mock.calls.length;

    await settle(350);
    expect(source.getTeamMembers).toHaveBeenCalledTimes(members);

    await hub.ring();
    await waitFor(() => expect(source.getTeamMembers).toHaveBeenCalledTimes(members + 1));
    await hub.ring();
    await hub.ring();
    await settle(50);
    expect(source.getTeamMembers).toHaveBeenCalledTimes(members + 1);
    await waitFor(() => expect(source.getTeamMembers).toHaveBeenCalledTimes(members + 2));
    await settle(350);
    expect(source.getTeamMembers).toHaveBeenCalledTimes(members + 2);
  });

  it("pulls at once and then on the timer when push turns unhealthy", async () => {
    shown(["alice"]);
    const hub = fakePushHub(true);
    const { source } = servingSource([member("alice")]);
    renderAvailability({ source, pushHub: hub, tickMs: 120 });
    await waitFor(() => expect(source.getTeamMembers).toHaveBeenCalled());
    await waitFor(() => expect(hub.subscribedTypes()).toEqual(["TeamAvailability"]));
    await settle(30);
    const before = source.getTeamMembers.mock.calls.length;

    act(() => hub.setConnected(false));
    await waitFor(() => expect(source.getTeamMembers).toHaveBeenCalledTimes(before + 1));
    await waitFor(() =>
      expect(source.getTeamMembers.mock.calls.length).toBeGreaterThanOrEqual(before + 2),
    );

    act(() => hub.setConnected(true));
    await settle(30);
    const after = source.getTeamMembers.mock.calls.length;
    await settle(300);
    expect(source.getTeamMembers).toHaveBeenCalledTimes(after);
  });

  it("keeps the timer on a server that does not ring the type", async () => {
    shown(["alice"]);
    const hub = fakePushHub(true);
    const { source } = servingSource([member("alice")], false);
    renderAvailability({ source, pushHub: hub, tickMs: 100 });
    await waitFor(() => expect(source.getTeamMembers.mock.calls.length).toBeGreaterThanOrEqual(3));
    expect(hub.subscribedTypes()).toEqual([]);
  });

  describe("hidden tab", () => {
    const setVisibility = (hidden: boolean) => {
      Object.defineProperty(document, "hidden", { configurable: true, value: hidden });
      Object.defineProperty(document, "visibilityState", {
        configurable: true,
        value: hidden ? "hidden" : "visible",
      });
      document.dispatchEvent(new Event("visibilitychange"));
    };
    afterEach(() => setVisibility(false));

    it("sends nothing while push is healthy and the type is served, then pulls once on show", async () => {
      shown(["alice"]);
      setVisibility(true);
      const hub = fakePushHub(true);
      const { source } = servingSource([member("alice")]);
      renderAvailability({
        source: { ...source, pushKnown: () => true },
        pushHub: hub,
        tickMs: 60,
      });
      await settle(400);
      expect(source.getTeamMembers).not.toHaveBeenCalled();

      setVisibility(false);
      await waitFor(() => expect(source.getTeamMembers).toHaveBeenCalledTimes(1));
      await settle(200);
      expect(source.getTeamMembers).toHaveBeenCalledTimes(1);
    });

    it("keeps the timer on an old server, also while hidden", async () => {
      shown(["alice"]);
      setVisibility(true);
      const hub = fakePushHub(true);
      const { source } = servingSource([member("alice")], false);
      renderAvailability({
        source: { ...source, pushKnown: () => true },
        pushHub: hub,
        tickMs: 60,
      });
      await waitFor(() => expect(source.getTeamMembers).toHaveBeenCalled(), { timeout: 2000 });
    });
  });
});
