import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { signalLane } from "@/lib/traffic/signaling-lane-client";
import {
  MeshPollLoop,
  PRIORITY_DIAL_MS,
  PUSH_CONNECT_FRESH_MS,
  STUCK_AFTER_FAIL_MS,
  PRIORITY_POLLS_PER_MINUTE,
  type MeshPollLoopContext,
} from "@/lib/rtc/session/mesh-poll-loop";
import {
  DOORBELL_HEARTBEAT_POLL_INTERVAL_MS,
  type MeshPollCadenceSnapshot,
} from "@/lib/rtc/session/poll-cadence";
import {
  pushHeartbeatHeaderValue,
  resetPushHeartbeatPeersForTests,
} from "@/lib/rtc/session/push-heartbeat-peers";
import type { RoomDoorbell } from "@/lib/rtc/session/room-doorbell";
import { LANE_DIAL_MS, RosterPeerClock } from "@/lib/rtc/session/roster-peer-clock";
import { MEET_RTC_POLL_INTERVALS, type RtcLinkState } from "@/lib/rtc/types";

function stableMeetCadence(): MeshPollCadenceSnapshot {
  return {
    channel: "meet",
    bindingKind: "media",
    rtcSignalsEnabled: true,
    roomPeers: [{ id: "peer-2", name: "Alex" }],
    linkStateOf: () => "connected",
    hidden: false,
    peerConnectionCount: 1,
  };
}

const postMessage = vi.fn();

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 8; i++) await Promise.resolve();
}

function createLoop(overrides: Partial<MeshPollLoopContext> = {}) {
  const scheduled: Array<{ delay: number; fn: () => void }> = [];
  const context: MeshPollLoopContext = {
    myId: () => "peer-1",
    poll: vi.fn(async () => ({ peers: [], messages: [] })),
    pollInput: () => ({ room: "room-1" }),
    setRosterSig: vi.fn(),
    onPoll: vi.fn(async () => {}),
    pollIntervals: () => MEET_RTC_POLL_INTERVALS,
    cadence: () => stableMeetCadence(),
    shouldRecover: () => false,
    recover: vi.fn(async () => {}),
    isVisible: () => true,
    log: vi.fn(),
    scheduleTimeout: ((fn: () => void, delay: number) => {
      scheduled.push({ delay, fn: fn as () => void });
      return scheduled.length as unknown as ReturnType<typeof setTimeout>;
    }) as typeof setTimeout,
    cancelTimeout: vi.fn() as typeof clearTimeout,
    doorbell: null,
    ...overrides,
  };
  return { loop: new MeshPollLoop(context), context, scheduled };
}

describe("MeshPollLoop.kick", () => {
  it("schedules at connectingMs when idle, not the steady idle delay", () => {
    const { loop, scheduled } = createLoop();
    loop.kick();
    expect(scheduled).toHaveLength(1);
    expect(scheduled[0]?.delay).toBe(MEET_RTC_POLL_INTERVALS.connectingMs);
    expect(scheduled[0]?.delay).toBe(400);
  });

  it("defers a kick during an in-flight poll and uses connectingMs on the next schedule", async () => {
    let resolvePoll!: (value: { peers: []; messages: [] }) => void;
    const poll = vi.fn(
      () =>
        new Promise<{ peers: []; messages: [] }>((resolve) => {
          resolvePoll = resolve;
        }),
    );
    const { loop, scheduled } = createLoop({ poll });

    loop.schedule(false);
    expect(scheduled[0]?.delay).toBe(400);
    scheduled[0]?.fn();
    expect(poll).toHaveBeenCalledTimes(1);

    loop.kick();
    // Still only the original timer; kick is deferred while in flight.
    expect(scheduled).toHaveLength(1);

    resolvePoll({ peers: [], messages: [] });
    await flushMicrotasks();

    expect(scheduled).toHaveLength(2);
    expect(scheduled[1]?.delay).toBe(MEET_RTC_POLL_INTERVALS.connectingMs);
  });

  it("release clears a pending kick so the next schedule is steady", async () => {
    let resolvePoll!: (value: { peers: []; messages: [] }) => void;
    const poll = vi.fn(
      () =>
        new Promise<{ peers: []; messages: [] }>((resolve) => {
          resolvePoll = resolve;
        }),
    );
    const { loop, scheduled } = createLoop({ poll });

    loop.schedule(false);
    scheduled[0]?.fn();
    loop.kick();
    loop.release();
    resolvePoll({ peers: [], messages: [] });
    await flushMicrotasks();

    // release cleared pendingKick; finally still schedules, but as steady (4000 ms idle).
    expect(scheduled.length).toBeGreaterThanOrEqual(2);
    expect(scheduled[scheduled.length - 1]?.delay).toBe(4000);
  });
});

describe("MeshPollLoop priority polls for kicks (#2804)", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  const priorityOf = (poll: ReturnType<typeof vi.fn>, call: number) =>
    (poll.mock.calls[call]?.[0] as { priority?: boolean }).priority === true;

  it("sends a kicked poll as priority and a regular poll without it", async () => {
    const poll = vi.fn(async () => ({ peers: [], messages: [] }));
    const { loop, scheduled } = createLoop({ poll });
    loop.schedule(true);
    scheduled[0]?.fn();
    await flushMicrotasks();
    loop.kick();
    scheduled.at(-1)?.fn();
    await flushMicrotasks();
    expect(poll).toHaveBeenCalledTimes(2);
    expect(priorityOf(poll, 0)).toBe(false);
    expect(priorityOf(poll, 1)).toBe(true);
  });

  it("keeps the priority of a kick deferred behind an in-flight poll", async () => {
    let resolvePoll!: (value: { peers: []; messages: [] }) => void;
    const poll = vi.fn(
      () =>
        new Promise<{ peers: []; messages: [] }>((resolve) => {
          resolvePoll = resolve;
        }),
    );
    const { loop, scheduled } = createLoop({ poll });
    loop.schedule(false);
    scheduled[0]?.fn();
    loop.kick();
    resolvePoll({ peers: [], messages: [] });
    await flushMicrotasks();
    scheduled.at(-1)?.fn();
    expect(priorityOf(poll, 0)).toBe(false);
    expect(priorityOf(poll, 1)).toBe(true);
  });

  it("caps priority polls per minute, then lets kicks queue as before", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const poll = vi.fn(async () => ({ peers: [], messages: [] }));
    const { loop, scheduled } = createLoop({ poll });
    const kickAndPoll = async () => {
      loop.kick();
      scheduled.at(-1)?.fn();
      await flushMicrotasks();
    };
    for (let index = 0; index <= PRIORITY_POLLS_PER_MINUTE; index += 1) await kickAndPoll();
    const flags = poll.mock.calls.map((_, call) => priorityOf(poll, call));
    expect(flags.filter(Boolean)).toHaveLength(PRIORITY_POLLS_PER_MINUTE);
    expect(flags.at(-1)).toBe(false);
    vi.setSystemTime(60_001);
    await kickAndPoll();
    expect(priorityOf(poll, poll.mock.calls.length - 1)).toBe(true);
  });

  it("gives one dial priority polls for 30 s, and a new dial after a quiet spell", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const poll = vi.fn(async () => ({ peers: [], messages: [] }));
    const { loop, scheduled } = createLoop({ poll });
    const kickAt = async (ms: number) => {
      vi.setSystemTime(ms);
      loop.kick();
      scheduled.at(-1)?.fn();
      await flushMicrotasks();
      return priorityOf(poll, poll.mock.calls.length - 1);
    };
    expect(await kickAt(0)).toBe(true);
    // Kicks keep coming every 20 s: still the same dial, past its 30 s.
    expect(await kickAt(20_000)).toBe(true);
    expect(await kickAt(40_000)).toBe(false);
    // 30 s without a kick: the next one is a new dial.
    expect(await kickAt(40_000 + PRIORITY_DIAL_MS)).toBe(true);
  });

  it("release drops a wanted priority", async () => {
    const poll = vi.fn(async () => ({ peers: [], messages: [] }));
    const { loop, scheduled } = createLoop({ poll });
    loop.kick();
    loop.release();
    loop.schedule(false);
    scheduled.at(-1)?.fn();
    await flushMicrotasks();
    expect(priorityOf(poll, 0)).toBe(false);
  });
});

function fakeDoorbell(connected: boolean) {
  const rings = new Set<() => void>();
  const statuses = new Set<(connected: boolean) => void>();
  let now = connected;
  const doorbell: RoomDoorbell = {
    get connected() {
      return now;
    },
    subscribe: (onRing) => {
      rings.add(onRing);
      return () => rings.delete(onRing);
    },
    subscribeStatus: (listener) => {
      statuses.add(listener);
      return () => statuses.delete(listener);
    },
  };
  return {
    doorbell,
    rings,
    ring: () => rings.forEach((onRing) => onRing()),
    setConnected(next: boolean) {
      now = next;
      statuses.forEach((listener) => listener(next));
    },
  };
}

describe("MeshPollLoop behind the push doorbell (#2294)", () => {
  beforeEach(() => {
    resetPushHeartbeatPeersForTests(() => null);
  });

  it("arms no steady poll while push carries the peer and polls at once on a ring (#2287)", async () => {
    const bell = fakeDoorbell(true);
    const { loop, scheduled, context } = createLoop({ doorbell: bell.doorbell });

    loop.schedule(true);
    expect(scheduled).toHaveLength(0);
    expect(pushHeartbeatHeaderValue()).toBe("meet:peer-1");

    bell.ring();
    expect(scheduled.at(-1)?.delay).toBe(MEET_RTC_POLL_INTERVALS.connectingMs);
    scheduled.at(-1)?.fn();
    await flushMicrotasks();
    expect(context.poll).toHaveBeenCalledTimes(1);
    // Nobody is connecting after that poll: no timer until the next ring.
    expect(scheduled).toHaveLength(1);
  });

  it("goes back to the room's own cadence as soon as push drops", () => {
    const bell = fakeDoorbell(true);
    const { loop, scheduled, context } = createLoop({ doorbell: bell.doorbell });
    loop.schedule(true);

    bell.setConnected(false);
    expect(scheduled.at(-1)?.delay).toBe(4000);

    // Back on push: the 4 s timer is cancelled and one catch-up poll replaces it. The
    // first push state is only a baseline, so a newcomer who joined before it connected
    // would never ring. After that poll no timer is armed.
    bell.setConnected(true);
    expect(context.cancelTimeout).toHaveBeenCalled();
    expect(scheduled.at(-1)?.delay).toBe(MEET_RTC_POLL_INTERVALS.connectingMs);
  });

  it("polls once when push connects, so a newcomer joined before the connect is found", async () => {
    const bell = fakeDoorbell(false);
    const { loop, scheduled, context } = createLoop({ doorbell: bell.doorbell });
    loop.schedule(true);

    bell.setConnected(true);
    expect(scheduled.at(-1)?.delay).toBe(MEET_RTC_POLL_INTERVALS.connectingMs);
    const armed = scheduled.length;
    scheduled.at(-1)?.fn();
    await flushMicrotasks();
    expect(context.poll).toHaveBeenCalledTimes(1);
    // Quiet room behind push: nothing more is armed after the catch-up.
    expect(scheduled).toHaveLength(armed);
  });

  it("skips the connect poll when the room polled just before (a page load)", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(1_000_000);
      const bell = fakeDoorbell(false);
      const { loop, scheduled, context } = createLoop({ doorbell: bell.doorbell });
      loop.schedule(false);
      scheduled.at(-1)?.fn();
      await flushMicrotasks();
      expect(context.poll).toHaveBeenCalledTimes(1);
      const armed = scheduled.length;

      vi.setSystemTime(1_000_000 + PUSH_CONNECT_FRESH_MS);
      bell.setConnected(true);
      // Straight to the push cadence: no catch-up poll, no timer for a quiet room.
      expect(scheduled).toHaveLength(armed);
      expect(context.cancelTimeout).toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("polls on connect once the room's last good poll is older than PUSH_CONNECT_FRESH_MS", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(1_000_000);
      const bell = fakeDoorbell(false);
      const { loop, scheduled, context } = createLoop({ doorbell: bell.doorbell });
      loop.schedule(false);
      scheduled.at(-1)?.fn();
      await flushMicrotasks();
      expect(context.poll).toHaveBeenCalledTimes(1);

      vi.setSystemTime(1_000_000 + PUSH_CONNECT_FRESH_MS + 1);
      bell.setConnected(true);
      expect(scheduled.at(-1)?.delay).toBe(MEET_RTC_POLL_INTERVALS.connectingMs);
    } finally {
      vi.useRealTimers();
    }
  });

  it("heartbeats every 30 s on a channel the push read does not keep alive", () => {
    const bell = fakeDoorbell(true);
    const { loop, scheduled } = createLoop({
      doorbell: bell.doorbell,
      cadence: () => ({ ...stableMeetCadence(), channel: "chat" }),
    });

    loop.schedule(true);
    expect(scheduled.at(-1)?.delay).toBe(DOORBELL_HEARTBEAT_POLL_INTERVAL_MS);
    expect(pushHeartbeatHeaderValue()).toBeNull();
  });

  it("keeps the 30 s heartbeat when the capped push header leaves its peer out", () => {
    const data = new Map<string, string>([
      [
        "wgw.rtc.pushPeers.other",
        JSON.stringify({
          at: Date.now(),
          peers: Array.from(
            { length: 32 },
            (_, index) => `collab:${index.toString(16).padStart(16, "0")}`,
          ),
        }),
      ],
    ]);
    resetPushHeartbeatPeersForTests(() => ({
      get length() {
        return data.size;
      },
      key: (index) => [...data.keys()][index] ?? null,
      getItem: (key) => data.get(key) ?? null,
      setItem: (key, value) => void data.set(key, value),
      removeItem: (key) => void data.delete(key),
    }));
    const bell = fakeDoorbell(true);
    const { loop, scheduled } = createLoop({ doorbell: bell.doorbell });

    loop.schedule(true);
    expect(pushHeartbeatHeaderValue()).not.toContain("meet:peer-1");
    expect(scheduled.at(-1)?.delay).toBe(DOORBELL_HEARTBEAT_POLL_INTERVAL_MS);
  });

  it("names its current peer on push reads and drops it when it stops", () => {
    let myId = "peer-1";
    const bell = fakeDoorbell(true);
    const { loop } = createLoop({ doorbell: bell.doorbell, myId: () => myId });

    loop.schedule(true);
    expect(pushHeartbeatHeaderValue()).toBe("meet:peer-1");

    myId = "peer-9";
    loop.schedule(true);
    expect(pushHeartbeatHeaderValue()).toBe("meet:peer-9");

    loop.stop();
    expect(pushHeartbeatHeaderValue()).toBeNull();
  });

  it("keeps a kicked poll when push connects right after the ring", async () => {
    const bell = fakeDoorbell(false);
    const { loop, scheduled, context } = createLoop({ doorbell: bell.doorbell });
    loop.schedule(true);

    bell.ring();
    bell.setConnected(true);
    expect(scheduled.at(-1)?.delay).toBe(MEET_RTC_POLL_INTERVALS.connectingMs);
    scheduled.at(-1)?.fn();
    await flushMicrotasks();
    expect(context.poll).toHaveBeenCalledTimes(1);
  });

  it("ignores rings after stop and unsubscribes on release", () => {
    const bell = fakeDoorbell(true);
    const { loop, scheduled } = createLoop({ doorbell: bell.doorbell });
    loop.schedule(true);
    const before = scheduled.length;

    loop.stop();
    bell.ring();
    expect(scheduled).toHaveLength(before);

    loop.release();
    expect(bell.rings.size).toBe(0);
  });
});

describe("MeshPollLoop Meet call lane signals (#2419)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal("navigator", { serviceWorker: { controller: { postMessage } } });
    postMessage.mockClear();
    signalLane("left", 0);
    postMessage.mockClear();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  const signals = () => postMessage.mock.calls.map(([message]) => message.signal as string);

  it("tells the worker a Meet room is in a call and re-sends it while quiet", () => {
    const { loop } = createLoop();
    loop.schedule(true);
    expect(signals()).toEqual(["call"]);
    vi.setSystemTime(Date.now() + 20_000);
    vi.advanceTimersByTime(15_000);
    expect(signals().filter((signal) => signal === "call").length).toBeGreaterThan(1);
    loop.stop();
    expect(signals().at(-1)).toBe("left");
  });

  it("opens the negotiation window only while a peer is being dialled", () => {
    const connected = createLoop();
    connected.loop.schedule(false);
    expect(signals()).not.toContain("negotiating");
    connected.loop.stop();
    postMessage.mockClear();
    const dialling = createLoop({
      cadence: () => ({ ...stableMeetCadence(), linkStateOf: () => null }),
    });
    dialling.loop.schedule(false);
    expect(signals()).toContain("negotiating");
    dialling.loop.stop();
  });

  it("lets a collab room ride the lane while it dials, without a call or a leave", () => {
    const linked = createLoop({ cadence: () => ({ ...stableMeetCadence(), channel: "collab" }) });
    linked.loop.schedule(false);
    linked.loop.stop();
    expect(postMessage).not.toHaveBeenCalled();
    const dialling = createLoop({
      cadence: () => ({ ...stableMeetCadence(), channel: "collab", linkStateOf: () => null }),
    });
    dialling.loop.schedule(false);
    dialling.loop.stop();
    expect(signals()).toEqual(["negotiating"]);
  });

  it("closes the lane for a dial that failed or went stale, and reopens it for a fresh one (#2460)", () => {
    let now = 0;
    const clock = new RosterPeerClock(() => now);
    let state: RtcLinkState | null = null;
    let peers = [{ id: "ghost", name: "Ghost" }];
    const cadence = (): MeshPollCadenceSnapshot => ({
      ...stableMeetCadence(),
      channel: "collab",
      roomPeers: peers,
      linkStateOf: () => state,
      isDialing: (id, linked) => clock.isDialing(id, linked),
      isFreshDial: (id, linked, s) => clock.isFreshDial(id, linked, s),
    });
    clock.noteRoster(["ghost"]);
    const { loop } = createLoop({ cadence });
    const lanePolls = () => signals().filter((signal) => signal === "negotiating").length;
    // Past the client's repeat throttle, so each poll decides on its own.
    const poll = () => {
      vi.setSystemTime(Date.now() + 3_000);
      loop.schedule(false);
    };

    poll();
    expect(lanePolls()).toBe(1);
    state = "failed";
    poll();
    expect(lanePolls()).toBe(1);
    state = null;
    now = LANE_DIAL_MS;
    poll();
    expect(lanePolls()).toBe(1);

    peers = [
      { id: "ghost", name: "Ghost" },
      { id: "bea", name: "Bea" },
    ];
    clock.noteRoster(["ghost", "bea"]);
    poll();
    expect(lanePolls()).toBe(2);
    loop.stop();
  });
});

describe("MeshPollLoop.onPollRecovered (#2937)", () => {
  it("reports the first poll that gets through after failed ones, once", async () => {
    const onPollRecovered = vi.fn();
    let fail = true;
    const poll = vi.fn(async () => {
      if (fail) throw new TypeError("Failed to fetch");
      return { peers: [], messages: [] };
    });
    const { loop, scheduled } = createLoop({ poll, onPollRecovered });
    const runNext = async () => {
      scheduled.at(-1)?.fn();
      await flushMicrotasks();
    };
    loop.schedule(false);
    await runNext();
    await runNext();
    expect(onPollRecovered).not.toHaveBeenCalled();
    fail = false;
    await runNext();
    expect(onPollRecovered).toHaveBeenCalledTimes(1);
    await runNext();
    expect(onPollRecovered).toHaveBeenCalledTimes(1);
  });
});

describe("MeshPollLoop.onSendOk (#2937)", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("does nothing while polls work", () => {
    const { loop, scheduled } = createLoop();
    loop.onSendOk();
    expect(scheduled).toHaveLength(0);
  });

  it("polls at once when a send gets through after a failed poll", async () => {
    const poll = vi.fn(async () => {
      throw new TypeError("Failed to fetch");
    });
    const { loop, scheduled } = createLoop({ poll });
    loop.schedule(false);
    scheduled.at(-1)?.fn();
    await flushMicrotasks();
    const before = scheduled.length;
    loop.onSendOk();
    expect(scheduled.length).toBe(before + 1);
    expect(scheduled.at(-1)?.delay).toBe(MEET_RTC_POLL_INTERVALS.connectingMs);
  });

  it("abandons a poll that hangs from the outage and drops its late result", async () => {
    vi.useFakeTimers();
    const onPollRecovered = vi.fn();
    const onPoll = vi.fn(async () => {});
    const hung: Array<(value: { peers: []; messages: [] }) => void> = [];
    let calls = 0;
    const poll = vi.fn(() => {
      calls += 1;
      if (calls === 1) return Promise.reject(new TypeError("Failed to fetch"));
      if (calls === 2) return new Promise<{ peers: []; messages: [] }>((r) => hung.push(r));
      return Promise.resolve({ peers: [], messages: [] });
    });
    const { loop, scheduled } = createLoop({ poll, onPoll, onPollRecovered });
    loop.schedule(false);
    scheduled.at(-1)?.fn();
    await flushMicrotasks();
    // The retry goes into the dead network and hangs.
    scheduled.at(-1)?.fn();
    await flushMicrotasks();
    expect(poll).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(STUCK_AFTER_FAIL_MS);
    loop.onSendOk();
    scheduled.at(-1)?.fn();
    await flushMicrotasks();
    expect(poll).toHaveBeenCalledTimes(3);
    expect(onPollRecovered).toHaveBeenCalledTimes(1);
    expect(onPoll).toHaveBeenCalledTimes(1);
    // The hung poll answers at last: its result is not applied.
    hung[0]?.({ peers: [], messages: [] });
    await flushMicrotasks();
    expect(onPoll).toHaveBeenCalledTimes(1);
  });

  it("keeps the kicked poll armed when the abandoned poll settles first", async () => {
    vi.useFakeTimers();
    const hung: Array<(value: { peers: []; messages: [] }) => void> = [];
    let calls = 0;
    const poll = vi.fn(() => {
      calls += 1;
      if (calls === 1) return Promise.reject(new TypeError("Failed to fetch"));
      return new Promise<{ peers: []; messages: [] }>((r) => hung.push(r));
    });
    const { loop, scheduled } = createLoop({ poll });
    loop.schedule(false);
    scheduled.at(-1)?.fn();
    await flushMicrotasks();
    scheduled.at(-1)?.fn();
    await flushMicrotasks();
    vi.advanceTimersByTime(STUCK_AFTER_FAIL_MS);
    loop.onSendOk();
    const kicked = scheduled.length;
    // The hung poll settles before the kicked timer fires.
    hung[0]?.({ peers: [], messages: [] });
    await flushMicrotasks();
    expect(scheduled.length).toBe(kicked);
    expect(scheduled.at(-1)?.delay).toBe(MEET_RTC_POLL_INTERVALS.connectingMs);
  });
});
