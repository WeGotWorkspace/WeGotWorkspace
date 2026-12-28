import { afterEach, describe, expect, it, vi } from "vitest";
import {
  isPushMessage,
  JmapPushHub,
  type EventSourceContext,
  type JmapPushHubOptions,
  type PushMessage,
} from "./jmap-push-hub";
import { resetTierCounters, summarizeTierEvent } from "./tier-counters";
import { FakeCrossTabBus } from "./mock/fake-cross-tab-bus";
import { FakeWebLocks } from "./mock/fake-web-locks";
import type { PushSink, PushTransport, StateChange } from "./push-transport";

const H1 = "1".repeat(32);
const H2 = "2".repeat(32);
const HC = "c".repeat(32);
const LEADER = "wgw-jmap-push/leader";

/** Let cross-tab messages (one task each) and lock hand-overs run. */
const settle = async () => {
  for (let i = 0; i < 6; i++) await new Promise((resolve) => setTimeout(resolve, 0));
};

type FakeEventSource = {
  ctx: EventSourceContext;
  sink: PushSink | null;
  stopped: boolean;
  reconnectNow: ReturnType<typeof vi.fn<(reason: string) => void>>;
  /** What `lastEventId()` answered the moment the stream was created. */
  firstId: Promise<string | null>;
};

function visibility(initial = true) {
  const listeners = new Set<() => void>();
  let visible = initial;
  return {
    visible: () => visible,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    set(next: boolean) {
      visible = next;
      for (const listener of listeners) listener();
    },
  };
}

/** Window focus for a fake tab; `focus(at)` is the user clicking into it at time `at`. */
function windowFocus() {
  const listeners = new Set<() => void>();
  let focusedAt = 0;
  return {
    focusedAt: () => focusedAt,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    focus(at: number) {
      focusedAt = at;
      for (const listener of listeners) listener();
    },
  };
}

function browser() {
  const locks = new FakeWebLocks();
  const bus = new FakeCrossTabBus<PushMessage>();
  const streams: FakeEventSource[] = [];
  const hubs: JmapPushHub[] = [];
  const tab = (
    tabId: string,
    opts: {
      visible?: boolean;
      inCall?: boolean;
      wakeTransports?: () => PushTransport[];
      noLocks?: boolean;
      roomWakeTiming?: JmapPushHubOptions["roomWakeTiming"];
    } = {},
  ) => {
    const roomWakeListeners = new Set<(wake?: { heardOnOwnMesh?: boolean }) => void>();
    const view = visibility(opts.visible ?? true);
    const call = visibility(opts.inCall ?? false);
    const focus = windowFocus();
    const hub = new JmapPushHub({
      tabId,
      topic: bus.topic(),
      locks: opts.noLocks ? null : locks.client(tabId),
      visibility: view,
      awake: { awake: call.visible, subscribe: call.subscribe },
      focus,
      createEventSource: (ctx) => {
        const stream: FakeEventSource = {
          ctx,
          sink: null,
          firstId: Promise.resolve(null),
          stopped: false,
          reconnectNow: vi.fn<(reason: string) => void>(),
        };
        stream.firstId = ctx.lastEventId();
        streams.push(stream);
        return {
          start(sink) {
            stream.sink = sink;
            return () => {
              stream.stopped = true;
            };
          },
          reconnectNow: stream.reconnectNow,
        };
      },
      wakeTransports: opts.wakeTransports,
      roomWakes: (listener) => {
        roomWakeListeners.add(listener);
        return () => roomWakeListeners.delete(listener);
      },
      roomWakeTiming: opts.roomWakeTiming,
    });
    hubs.push(hub);
    /** A peer's room wake reached this tab's mesh. */
    const roomWake = (wake?: { heardOnOwnMesh?: boolean }) => {
      for (const listener of roomWakeListeners) listener(wake);
    };
    return { hub, view, call, focus, roomWake, roomWakeListeners };
  };
  const live = () => streams.filter((stream) => !stream.stopped);
  return { locks, bus, streams, live, tab, hubs };
}

const change = (states: Record<string, string>): StateChange => ({
  "@type": "StateChange",
  changed: { alice: states },
});

let cleanup: Array<() => void> = [];
afterEach(() => {
  for (const fn of cleanup) fn();
  cleanup = [];
});

describe("JmapPushHub", () => {
  it("opens one stream per browser, in the tab that holds the lock", async () => {
    const b = browser();
    const a = b.tab("a");
    const c = b.tab("c");
    cleanup.push(a.hub.subscribe(["Note"], vi.fn()), c.hub.subscribe(["Note"], vi.fn()));
    await settle();
    expect(b.streams).toHaveLength(1);
    expect(b.locks.holder("wgw-jmap-push/leader")).toBe("a");
  });

  it("reports leading only in the tab that holds the stream", async () => {
    const b = browser();
    const a = b.tab("a");
    const c = b.tab("c");
    expect(a.hub.leading).toBe(false);
    const leaveA = a.hub.subscribe(["Note"], vi.fn());
    cleanup.push(c.hub.subscribe(["Note"], vi.fn()));
    await settle();
    expect([a.hub.leading, c.hub.leading]).toEqual([true, false]);

    leaveA();
    await settle();
    expect([a.hub.leading, c.hub.leading]).toEqual([false, true]);
  });

  it("counts the stream turning unhealthy from the transport, not from a handover", async () => {
    resetTierCounters();
    const b = browser();
    const a = b.tab("a", { visible: false });
    cleanup.push(a.hub.subscribe(["Note"], vi.fn()));
    await settle();
    b.live()[0]!.ctx.onStatus(true);
    const down = () => summarizeTierEvent("streamDown", 60_000).total;
    expect(down()).toBe(0);

    // Another tab turns visible: the hidden leader hands over, the new leader
    // publishes `connected: false` before its transport answers.
    const c = b.tab("c", { visible: true });
    cleanup.push(c.hub.subscribe(["Note"], vi.fn()));
    await settle();
    expect(b.locks.holder("wgw-jmap-push/leader")).toBe("c");
    expect(down()).toBe(0);

    b.live()[0]!.ctx.onStatus(true);
    b.live()[0]!.ctx.onStatus(false);
    expect(down()).toBe(1);
  });

  it("opens no stream while nothing subscribes", async () => {
    const b = browser();
    b.tab("a");
    await settle();
    expect(b.streams).toHaveLength(0);
  });

  it("fans a StateChange out to every tab once, the leader included", async () => {
    const b = browser();
    const a = b.tab("a");
    const c = b.tab("c");
    const inA = vi.fn(async () => true);
    const inC = vi.fn(async () => true);
    cleanup.push(a.hub.subscribe(["Note"], inA), c.hub.subscribe(["Note"], inC));
    await settle();

    b.live()[0]!.sink!.deliver(change({ Note: "n2" }), `v1;Note=${H1}`);
    await settle();
    expect(inA.mock.calls).toEqual([[{ Note: "n2" }, "alice"]]);
    expect(inC.mock.calls).toEqual([[{ Note: "n2" }, "alice"]]);
  });

  it("only passes a listener the types it subscribed to", async () => {
    const b = browser();
    const a = b.tab("a");
    const notes = vi.fn(async () => true);
    cleanup.push(a.hub.subscribe(["Note"], notes));
    await settle();
    b.live()[0]!.sink!.deliver(change({ Calendar: "c2" }), `v1;Calendar=${HC}`);
    await settle();
    expect(notes).not.toHaveBeenCalled();
  });

  describe("confirmed hashes", () => {
    it("rebuilds Last-Event-ID from what every subscribed tab confirmed", async () => {
      const b = browser();
      const a = b.tab("a");
      const c = b.tab("c");
      let cOk = false;
      cleanup.push(
        a.hub.subscribe(["Note"], async () => true),
        c.hub.subscribe(["Note"], async () => cOk),
      );
      await settle();
      const stream = b.live()[0]!;
      expect(await stream.ctx.lastEventId()).toBeNull();

      stream.sink!.deliver(change({ Note: "n1", Calendar: "c1" }), `v1;Calendar=${HC};Note=${H1}`);
      await settle();
      // Tab c failed its sync: Note stays out, Calendar has no subscriber and counts as confirmed.
      expect(await stream.ctx.lastEventId()).toBe(`v1;Calendar=${HC}`);

      cOk = true;
      stream.sink!.deliver(change({ Note: "n1" }), `v1;Calendar=${HC};Note=${H1}`);
      await settle();
      expect(await stream.ctx.lastEventId()).toBe(`v1;Calendar=${HC};Note=${H1}`);
    });

    it("a new leader reconnects with the id rebuilt from its own copy", async () => {
      const b = browser();
      const a = b.tab("a");
      const c = b.tab("c");
      const leaveA = a.hub.subscribe(["Note"], async () => true);
      cleanup.push(c.hub.subscribe(["Note"], async () => true));
      await settle();
      b.live()[0]!.sink!.deliver(change({ Note: "n2" }), `v1;Note=${H2}`);
      await settle();

      leaveA();
      await settle();
      expect(b.streams).toHaveLength(2);
      const next = b.live();
      expect(next).toHaveLength(1);
      expect(b.locks.holder("wgw-jmap-push/leader")).toBe("c");
      expect(await next[0]!.ctx.lastEventId()).toBe(`v1;Note=${H2}`);
    });

    it("a new leader never claims a type that a live tab it has not heard from failed to sync", async () => {
      const b = browser();
      const a = b.tab("a");
      cleanup.push(a.hub.subscribe(["Note"], async () => false));
      await settle();
      const c = b.tab("c");
      cleanup.push(c.hub.subscribe(["ChatMessage"], async () => true));
      await settle();
      b.live()[0]!.sink!.deliver(change({ Note: "n1" }), `v1;Note=${H1}`);
      await settle();

      a.view.set(false);
      await settle();
      expect(b.locks.holder(LEADER)).toBe("c");
      expect((await b.streams[1]!.firstId) ?? "").not.toContain(`Note=${H1}`);
    });

    it("a restarted hub forgets what it heard from other tabs before it stopped", async () => {
      const b = browser();
      const a = b.tab("a");
      const c = b.tab("c");
      cleanup.push(a.hub.subscribe(["Note"], async () => true));
      const leaveC = c.hub.subscribe(["ChatMessage"], async () => true);
      await settle();
      b.live()[0]!.sink!.deliver(change({ Note: "n1" }), `v1;Calendar=${HC};Note=${H1}`);
      await settle();

      // While c is stopped, tab a starts on Calendar; c never hears that.
      leaveC();
      await settle();
      cleanup.push(a.hub.subscribe(["Calendar"], async () => false));
      await settle();
      cleanup.push(c.hub.subscribe(["ChatMessage"], async () => true));
      a.view.set(false);
      await settle();

      expect(b.locks.holder(LEADER)).toBe("c");
      // A stale copy would claim Calendar=HC for nobody and skip tab a's Calendar.
      expect(await b.live()[0]!.firstId).toBeNull();
      // Tab a answered the roll-call: Calendar is left out until it confirms.
      expect(await b.live()[0]!.ctx.lastEventId()).toBe(`v1;Note=${H1}`);
    });

    it("a new leader without a copy sends no id", async () => {
      const b = browser();
      const a = b.tab("a");
      const leaveA = a.hub.subscribe(["Note"], async () => true);
      await settle();
      b.live()[0]!.sink!.deliver(change({ Note: "n2" }), `v1;Note=${H2}`);
      await settle();
      leaveA();
      await settle();

      const late = b.tab("late");
      cleanup.push(late.hub.subscribe(["Note"], async () => true));
      await settle();
      expect(await b.live()[0]!.ctx.lastEventId()).toBeNull();
    });

    it("ignores a tab that crashed without saying bye", async () => {
      const b = browser();
      const a = b.tab("a");
      const c = b.tab("c");
      cleanup.push(
        a.hub.subscribe(["Note"], async () => true),
        c.hub.subscribe(["Note"], async () => false),
      );
      await settle();
      const stream = b.live()[0]!;
      stream.sink!.deliver(change({ Note: "n1" }), `v1;Note=${H1}`);
      await settle();
      expect(await stream.ctx.lastEventId()).toBeNull();

      b.locks.crash("c");
      expect(await stream.ctx.lastEventId()).toBe(`v1;Note=${H1}`);
    });

    it("forgets a tab that unsubscribed", async () => {
      const b = browser();
      const a = b.tab("a");
      const c = b.tab("c");
      cleanup.push(a.hub.subscribe(["Note"], async () => true));
      const leaveC = c.hub.subscribe(["Note"], async () => false);
      await settle();
      const stream = b.live()[0]!;
      stream.sink!.deliver(change({ Note: "n1" }), `v1;Note=${H1}`);
      await settle();
      leaveC();
      await settle();
      expect(await stream.ctx.lastEventId()).toBe(`v1;Note=${H1}`);
    });
  });

  describe("visibility", () => {
    it("reports every tab hidden only when no subscribed tab is visible", async () => {
      const b = browser();
      const a = b.tab("a", { visible: false });
      const c = b.tab("c", { visible: true });
      cleanup.push(a.hub.subscribe(["Note"], vi.fn()), c.hub.subscribe(["Note"], vi.fn()));
      await settle();
      const stream = b.live()[0]!;
      expect(await stream.ctx.everyTabHidden()).toBe(false);
      c.view.set(false);
      await settle();
      expect(await stream.ctx.everyTabHidden()).toBe(true);
    });

    // A hidden tab in a live Meet call local-acks, so it must hear a new inbox
    // row within the 20 s grace, not on the 30 s hidden pace (#2129).
    it("does not report every tab hidden while a hidden tab is in a Meet call", async () => {
      const b = browser();
      const a = b.tab("a", { visible: false, inCall: true });
      cleanup.push(a.hub.subscribe(["Notification"], vi.fn()));
      await settle();
      const stream = b.live()[0]!;
      expect(await stream.ctx.everyTabHidden()).toBe(false);
      a.call.set(false);
      await settle();
      expect(await stream.ctx.everyTabHidden()).toBe(true);
      a.call.set(true);
      await settle();
      expect(await stream.ctx.everyTabHidden()).toBe(false);
    });

    it("a hidden tab that joins a Meet call wakes the leader", async () => {
      const b = browser();
      const a = b.tab("a", { visible: false });
      cleanup.push(a.hub.subscribe(["Notification"], vi.fn()));
      await settle();
      a.call.set(true);
      await settle();
      expect(b.live()[0]!.reconnectNow).toHaveBeenCalledWith("awake");
    });

    it("a hidden leader hands the stream to a hidden tab in a Meet call", async () => {
      const b = browser();
      const a = b.tab("a", { visible: false });
      const c = b.tab("c", { visible: false });
      cleanup.push(a.hub.subscribe(["Note"], vi.fn()), c.hub.subscribe(["Note"], vi.fn()));
      await settle();
      expect(b.locks.holder(LEADER)).toBe("a");

      c.call.set(true);
      await settle();
      expect(b.locks.holder(LEADER)).toBe("c");
      expect(b.live()).toHaveLength(1);
    });

    it("a hidden leader in a Meet call keeps the stream", async () => {
      const b = browser();
      const a = b.tab("a", { inCall: true });
      const c = b.tab("c");
      cleanup.push(a.hub.subscribe(["Note"], vi.fn()), c.hub.subscribe(["Note"], vi.fn()));
      await settle();
      expect(b.locks.holder(LEADER)).toBe("a");

      a.view.set(false);
      await settle();
      expect(b.locks.holder(LEADER)).toBe("a");
      expect(b.streams).toHaveLength(1);
    });

    it("a Meet call does not make a hidden tab the front tab", async () => {
      const b = browser();
      const a = b.tab("a", { visible: false, inCall: true });
      cleanup.push(a.hub.subscribe(["Note"], vi.fn()));
      await settle();
      expect(await a.hub.frontTab()).toBeNull();
    });

    it("a tab that becomes visible wakes the leader", async () => {
      const b = browser();
      const a = b.tab("a");
      const c = b.tab("c", { visible: false });
      cleanup.push(a.hub.subscribe(["Note"], vi.fn()), c.hub.subscribe(["Note"], vi.fn()));
      await settle();
      c.view.set(true);
      await settle();
      expect(b.live()[0]!.reconnectNow).toHaveBeenCalledWith("visible");
    });

    // Chrome runs the timers of a tab hidden for 5 minutes once a minute, so a
    // hidden leader would reconnect late while another tab is on screen.
    it("a leader that becomes hidden hands the stream to a visible tab", async () => {
      const b = browser();
      const a = b.tab("a");
      const c = b.tab("c");
      cleanup.push(a.hub.subscribe(["Note"], vi.fn()), c.hub.subscribe(["Note"], vi.fn()));
      await settle();
      expect(b.locks.holder(LEADER)).toBe("a");

      a.view.set(false);
      await settle();
      expect(b.locks.holder(LEADER)).toBe("c");
      expect(b.streams).toHaveLength(2);
      expect(b.live()).toEqual([b.streams[1]]);
    });

    it("a hidden leader keeps the stream while every tab is hidden, and hands it over when one shows", async () => {
      const b = browser();
      const a = b.tab("a", { visible: false });
      const c = b.tab("c", { visible: false });
      cleanup.push(a.hub.subscribe(["Note"], vi.fn()), c.hub.subscribe(["Note"], vi.fn()));
      await settle();
      expect(b.locks.holder(LEADER)).toBe("a");
      expect(b.streams).toHaveLength(1);

      c.view.set(true);
      await settle();
      expect(b.locks.holder(LEADER)).toBe("c");
      expect(b.live()).toHaveLength(1);
    });

    it("a hidden leader hands over to a visible tab that joins later", async () => {
      const b = browser();
      const a = b.tab("a", { visible: false });
      cleanup.push(a.hub.subscribe(["Note"], vi.fn()));
      await settle();
      expect(b.locks.holder(LEADER)).toBe("a");

      const c = b.tab("c");
      cleanup.push(c.hub.subscribe(["Note"], vi.fn()));
      await settle();
      expect(b.locks.holder(LEADER)).toBe("c");
      expect(b.live()).toHaveLength(1);
    });

    // A browser grants the new tab's visible lock a while after its first
    // message; the hidden leader must not depend on that lock to hand over.
    it("a hidden leader hands over to a visible tab that joins before its visible lock is granted", async () => {
      const b = browser();
      const a = b.tab("a", { visible: false });
      cleanup.push(a.hub.subscribe(["Note"], vi.fn()));
      await settle();
      expect(b.locks.holder(LEADER)).toBe("a");

      const grantVisible = b.locks.deferGrants("wgw-jmap-push/visible/");
      const c = b.tab("c");
      cleanup.push(c.hub.subscribe(["Note"], vi.fn()));
      await settle();
      grantVisible();
      await settle();
      expect(b.locks.holder(LEADER)).toBe("c");
      expect(b.live()).toHaveLength(1);
    });

    // The fake bus delivers to tabs in the order their topics were created. A
    // hidden tab created before the leader hears the joiner while it still
    // waits in the leader queue, and gets the lock before the joiner does.
    it("a hidden tab waiting in the leader queue hands over to a visible tab that just joined", async () => {
      const b = browser();
      const waiting = b.tab("b", { visible: false });
      const leader = b.tab("a", { visible: false });
      cleanup.push(leader.hub.subscribe(["Note"], vi.fn()));
      cleanup.push(waiting.hub.subscribe(["Note"], vi.fn()));
      await settle();
      expect(b.locks.holder(LEADER)).toBe("a");

      const grantVisible = b.locks.deferGrants("wgw-jmap-push/visible/");
      const c = b.tab("c");
      cleanup.push(c.hub.subscribe(["Note"], vi.fn()));
      await settle();
      expect(b.locks.holder(LEADER)).toBe("c");
      expect(b.live()).toHaveLength(1);

      grantVisible();
      await settle();
      expect(b.locks.holder(LEADER)).toBe("c");
      expect(b.live()).toHaveLength(1);
    });

    it("a hidden tab waiting in the leader queue that becomes visible takes the stream", async () => {
      const b = browser();
      const waiting = b.tab("b", { visible: false });
      const leader = b.tab("a", { visible: false });
      cleanup.push(leader.hub.subscribe(["Note"], vi.fn()));
      cleanup.push(waiting.hub.subscribe(["Note"], vi.fn()));
      await settle();
      expect(b.locks.holder(LEADER)).toBe("a");

      b.locks.deferGrants("wgw-jmap-push/visible/");
      waiting.view.set(true);
      await settle();
      expect(b.locks.holder(LEADER)).toBe("b");
      expect(b.live()).toHaveLength(1);
    });

    it("a tab that becomes hidden again no longer draws the stream to it", async () => {
      const b = browser();
      const a = b.tab("a", { visible: false });
      const c = b.tab("c", { visible: false });
      cleanup.push(a.hub.subscribe(["Note"], vi.fn()), c.hub.subscribe(["Note"], vi.fn()));
      await settle();
      c.view.set(true);
      c.view.set(false);
      await settle();
      const holder = b.locks.holder(LEADER);
      const streams = b.streams.length;
      await settle();
      expect(b.locks.holder(LEADER)).toBe(holder);
      expect(b.streams).toHaveLength(streams);
      expect(b.live()).toHaveLength(1);
    });

    // A tab can say it is visible and crash before its locks show it, without
    // a bye. The hidden tabs must not pass the lock between them forever.
    it("hidden tabs settle the stream when a tab that said it is visible crashed", async () => {
      const b = browser();
      const a = b.tab("a", { visible: false });
      const c = b.tab("c", { visible: false });
      cleanup.push(a.hub.subscribe(["Note"], vi.fn()), c.hub.subscribe(["Note"], vi.fn()));
      await settle();

      const ghost = b.bus.topic();
      ghost.publish({
        v: 1,
        kind: "tab",
        tabId: "ghost",
        types: ["Note"],
        confirmed: {},
        visible: true,
      });
      ghost.close();
      await settle();
      await settle();
      const streams = b.streams.length;
      await settle();
      expect(b.streams).toHaveLength(streams);
      expect(streams).toBeLessThanOrEqual(3);
      expect(b.live()).toHaveLength(1);
    });

    it("a visible leader keeps the stream when another tab shows", async () => {
      const b = browser();
      const a = b.tab("a");
      const c = b.tab("c", { visible: false });
      cleanup.push(a.hub.subscribe(["Note"], vi.fn()), c.hub.subscribe(["Note"], vi.fn()));
      await settle();
      c.view.set(true);
      await settle();
      expect(b.locks.holder(LEADER)).toBe("a");
      expect(b.streams).toHaveLength(1);
    });
  });

  describe("transports", () => {
    it("lets a wake-only transport wake the stream but never deliver", async () => {
      const b = browser();
      let meshSink: PushSink | null = null;
      const stopMesh = vi.fn();
      const mesh: PushTransport = {
        start(sink) {
          meshSink = sink;
          return stopMesh;
        },
      };
      const a = b.tab("a", { wakeTransports: () => [mesh] });
      const listener = vi.fn(async () => true);
      const leave = a.hub.subscribe(["Note"], listener);
      await settle();

      meshSink!.wake("check-now");
      expect(b.live()[0]!.reconnectNow).toHaveBeenCalledWith("check-now");
      meshSink!.deliver(change({ Note: "forged" }), `v1;Note=${H1}`);
      await settle();
      expect(listener).not.toHaveBeenCalled();

      leave();
      await settle();
      expect(stopMesh).toHaveBeenCalled();
    });

    it("a room wake in a tab that does not lead reaches the leader over the topic", async () => {
      const b = browser();
      const a = b.tab("a");
      const c = b.tab("c");
      cleanup.push(a.hub.subscribe(["Note"], vi.fn()), c.hub.subscribe(["Note"], vi.fn()));
      await settle();
      expect(a.hub.leading).toBe(true);

      c.roomWake();
      await settle();
      expect(b.live()[0]!.reconnectNow).toHaveBeenCalledTimes(1);
      expect(b.live()[0]!.reconnectNow).toHaveBeenCalledWith("check-now");
    });

    it("listens for room wakes only while the tab has a subscriber", async () => {
      const b = browser();
      const a = b.tab("a");
      expect(a.roomWakeListeners.size).toBe(0);
      const leave = a.hub.subscribe(["Note"], vi.fn());
      expect(a.roomWakeListeners.size).toBe(1);
      leave();
      expect(a.roomWakeListeners.size).toBe(0);
    });

    it("the leader merges room wakes from every tab: one early read per gap, 20 a minute", async () => {
      let now = 0;
      const timers: Array<{ at: number; run: () => void }> = [];
      const timing: JmapPushHubOptions["roomWakeTiming"] = {
        now: () => now,
        setTimeoutFn: (run, ms) => {
          const timer = { at: now + ms, run };
          timers.push(timer);
          return timer;
        },
        clearTimeoutFn: (timer) => timers.splice(timers.indexOf(timer as never), 1),
      };
      const advance = (ms: number) => {
        now += ms;
        for (const timer of timers.filter((t) => t.at <= now)) {
          timers.splice(timers.indexOf(timer), 1);
          timer.run();
        }
      };
      const b = browser();
      const a = b.tab("a", { roomWakeTiming: timing });
      const c = b.tab("c", { roomWakeTiming: timing });
      const d = b.tab("d", { roomWakeTiming: timing });
      cleanup.push(
        a.hub.subscribe(["Note"], vi.fn()),
        c.hub.subscribe(["Note"], vi.fn()),
        d.hub.subscribe(["Note"], vi.fn()),
      );
      await settle();
      const stream = b.live()[0]!;
      const readsAt: number[] = [];
      stream.reconnectNow.mockImplementation(() => readsAt.push(now));

      // The same wake reaches all three tabs (presence hands envelopes to every window).
      // Only the window that dialed the mesh heard it on its own; the others got a copy.
      a.roomWake({ heardOnOwnMesh: false });
      c.roomWake({ heardOnOwnMesh: true });
      d.roomWake({ heardOnOwnMesh: false });
      await settle();
      expect(readsAt).toEqual([0]);
      advance(2_000);
      expect(readsAt).toEqual([0]);

      // A flood for 90 s, every 500 ms in some tab: never two reads within 2 s, never 21 in a minute.
      for (let t = 0; t < 90_000; t += 500) {
        [a, c, d][(t / 500) % 3]!.roomWake();
        await settle();
        advance(500);
      }
      for (let i = 1; i < readsAt.length; i++) {
        expect(readsAt[i]! - readsAt[i - 1]!).toBeGreaterThanOrEqual(2_000);
      }
      for (const first of readsAt) {
        expect(readsAt.filter((t) => t >= first && t < first + 60_000).length).toBeLessThanOrEqual(
          20,
        );
      }
      expect(readsAt.length).toBeGreaterThan(20);
    });

    it("a wake in another tab reaches the leader", async () => {
      const b = browser();
      const a = b.tab("a");
      const c = b.tab("c");
      cleanup.push(a.hub.subscribe(["Note"], vi.fn()), c.hub.subscribe(["Note"], vi.fn()));
      await settle();
      c.hub.wake("saved");
      await settle();
      expect(b.live()[0]!.reconnectNow).toHaveBeenCalledWith("saved");
    });
  });

  describe("status", () => {
    it("shares push connected or down with every tab", async () => {
      const b = browser();
      const a = b.tab("a");
      const c = b.tab("c");
      const seen = vi.fn();
      cleanup.push(
        a.hub.subscribe(["Note"], vi.fn()),
        c.hub.subscribe(["Note"], vi.fn()),
        c.hub.subscribeStatus(seen),
      );
      await settle();
      expect(c.hub.connected).toBe(false);

      b.live()[0]!.ctx.onStatus(true);
      await settle();
      expect(a.hub.connected).toBe(true);
      expect(c.hub.connected).toBe(true);
      expect(seen).toHaveBeenLastCalledWith(true);

      b.live()[0]!.ctx.onStatus(false);
      await settle();
      expect(c.hub.connected).toBe(false);
    });

    it("a tab that joins later learns the current status", async () => {
      const b = browser();
      const a = b.tab("a");
      cleanup.push(a.hub.subscribe(["Note"], vi.fn()));
      await settle();
      b.live()[0]!.ctx.onStatus(true);
      await settle();

      const late = b.tab("late");
      cleanup.push(late.hub.subscribe(["Note"], vi.fn()));
      await settle();
      expect(late.hub.connected).toBe(true);
    });

    it("a tab whose hub stopped reports push down", async () => {
      const b = browser();
      const a = b.tab("a");
      const leave = a.hub.subscribe(["Note"], vi.fn());
      await settle();
      b.live()[0]!.ctx.onStatus(true);
      leave();
      expect(a.hub.connected).toBe(false);
    });
  });

  describe("front tab", () => {
    const front = async (...tabs: Array<{ hub: JmapPushHub }>) =>
      Promise.all(tabs.map(async (tab) => (await tab.hub.frontTab())?.tabId ?? null));

    it("elects the most recently focused visible tab, the same one in every tab", async () => {
      const b = browser();
      const a = b.tab("a");
      const c = b.tab("c");
      cleanup.push(a.hub.subscribe(["Note"], vi.fn()), c.hub.subscribe(["Note"], vi.fn()));
      a.focus.focus(100);
      c.focus.focus(200);
      await settle();
      expect(await front(a, c)).toEqual(["c", "c"]);
      expect((await c.hub.frontTab())?.self).toBe(true);
      expect((await a.hub.frontTab())?.self).toBe(false);

      a.focus.focus(300);
      await settle();
      expect(await front(a, c)).toEqual(["a", "a"]);
    });

    it("a tab that joins later learns the others' focus at once", async () => {
      const b = browser();
      const a = b.tab("a");
      const c = b.tab("c");
      cleanup.push(c.hub.subscribe(["Note"], vi.fn()));
      c.focus.focus(200);
      await settle();
      // "a" opens in the background: it never had focus, and "c" publishes nothing new.
      cleanup.push(a.hub.subscribe(["Note"], vi.fn()));
      await settle();
      expect(await front(a, c)).toEqual(["c", "c"]);
    });

    it("never elects a hidden tab, and elects none when every tab is hidden", async () => {
      const b = browser();
      const a = b.tab("a");
      const c = b.tab("c");
      cleanup.push(a.hub.subscribe(["Note"], vi.fn()), c.hub.subscribe(["Note"], vi.fn()));
      a.focus.focus(100);
      c.focus.focus(200);
      c.view.set(false);
      await settle();
      expect(await front(a, c)).toEqual(["a", "a"]);

      a.view.set(false);
      await settle();
      expect(await front(a, c)).toEqual([null, null]);
    });

    it("drops a tab that closed or crashed", async () => {
      const b = browser();
      const a = b.tab("a");
      const c = b.tab("c");
      const d = b.tab("d");
      const leaveC = c.hub.subscribe(["Note"], vi.fn());
      cleanup.push(a.hub.subscribe(["Note"], vi.fn()), d.hub.subscribe(["Note"], vi.fn()));
      a.focus.focus(100);
      c.focus.focus(300);
      d.focus.focus(200);
      await settle();
      expect(await front(a)).toEqual(["c"]);

      leaveC();
      await settle();
      expect(await front(a, d)).toEqual(["d", "d"]);

      b.locks.crash("d");
      await settle();
      expect(await front(a)).toEqual(["a"]);
    });

    it("carries the route each tab reported", async () => {
      const b = browser();
      const a = b.tab("a");
      const c = b.tab("c");
      cleanup.push(a.hub.subscribe(["Note"], vi.fn()), c.hub.subscribe(["Note"], vi.fn()));
      c.hub.setRoute("/meet/dms/bob");
      c.focus.focus(200);
      a.hub.setRoute("/docs");
      a.focus.focus(100);
      await settle();
      expect(await a.hub.frontTab()).toEqual({
        tabId: "c",
        self: false,
        focusedAt: 200,
        route: "/meet/dms/bob",
      });

      c.hub.setRoute("/calendar");
      await settle();
      expect((await a.hub.frontTab())?.route).toBe("/calendar");
    });

    it("without Web Locks knows only this tab", async () => {
      const b = browser();
      const a = b.tab("a", { noLocks: true });
      cleanup.push(a.hub.subscribe(["Note"], vi.fn()));
      a.hub.setRoute("/tasks");
      expect(await a.hub.frontTab()).toMatchObject({ tabId: "a", self: true, route: "/tasks" });
      a.view.set(false);
      expect(await a.hub.frontTab()).toBeNull();
    });
  });

  it("without Web Locks it opens no stream and the apps keep polling", async () => {
    const b = browser();
    const a = b.tab("a", { noLocks: true });
    const listener = vi.fn();
    cleanup.push(a.hub.subscribe(["Note"], listener));
    await settle();
    expect(b.streams).toHaveLength(0);
    expect(a.hub.connected).toBe(false);
  });

  it("stops calling a listener after it unsubscribed", async () => {
    const b = browser();
    const a = b.tab("a");
    const c = b.tab("c");
    const inC = vi.fn(async () => true);
    cleanup.push(
      a.hub.subscribe(
        ["Note"],
        vi.fn(async () => true),
      ),
    );
    const leaveC = c.hub.subscribe(["Note"], inC);
    await settle();
    leaveC();
    b.live()[0]!.sink!.deliver(change({ Note: "n3" }), `v1;Note=${H1}`);
    await settle();
    expect(inC).not.toHaveBeenCalled();
  });
});

describe("isPushMessage", () => {
  it("accepts hub messages and drops anything else on the channel", () => {
    expect(isPushMessage({ v: 1, kind: "wake", reason: "x" })).toBe(true);
    expect(isPushMessage({ v: 2, kind: "wake" })).toBe(false);
    expect(isPushMessage({ v: 1, kind: "other" })).toBe(false);
    expect(isPushMessage(null)).toBe(false);
  });
});
