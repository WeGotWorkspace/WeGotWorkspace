/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  getPrincipalLinkRegistry,
  resetPrincipalLinkRegistryForTests,
} from "@/lib/rtc/session/principal-link-registry";
import type { RtcPeerDescriptor } from "@/lib/rtc/types";
import { TeamPresenceSession } from "@/presence-core/src/team-presence-session";
import {
  createPresenceStore,
  type PresenceVisibilityPort,
} from "@/presence-core/src/presence-store";
import type {
  PresenceEnvelope,
  PresenceMeshEvent,
  PresenceMeshSession,
} from "@/presence-core/src/presence-types";
import {
  PRINCIPAL_ELECTION_GRACE_MS,
  PrincipalTabCoordinator,
} from "@/presence-core/src/principal-tab-sync";

class MockBroadcastChannel {
  static peers: MockBroadcastChannel[] = [];

  onmessage: ((event: MessageEvent) => void) | null = null;

  constructor(_name: string) {
    MockBroadcastChannel.peers.push(this);
  }

  postMessage(data: unknown): void {
    for (const peer of MockBroadcastChannel.peers) {
      if (peer !== this) peer.onmessage?.({ data } as MessageEvent);
    }
  }

  close(): void {
    const index = MockBroadcastChannel.peers.indexOf(this);
    if (index >= 0) MockBroadcastChannel.peers.splice(index, 1);
  }
}

/** Queues posts until `flush()` — models async BroadcastChannel delivery. */
class DeferredBroadcastChannel {
  static peers: DeferredBroadcastChannel[] = [];

  static queue: Array<{ from: DeferredBroadcastChannel; data: unknown }> = [];

  onmessage: ((event: MessageEvent) => void) | null = null;

  constructor(_name: string) {
    DeferredBroadcastChannel.peers.push(this);
  }

  postMessage(data: unknown): void {
    DeferredBroadcastChannel.queue.push({ from: this, data });
  }

  close(): void {
    const index = DeferredBroadcastChannel.peers.indexOf(this);
    if (index >= 0) DeferredBroadcastChannel.peers.splice(index, 1);
  }

  static flush(): void {
    // Drain nested replies (e.g. discovery `sendPing`) like a burst of BC tasks.
    while (DeferredBroadcastChannel.queue.length > 0) {
      const batch = DeferredBroadcastChannel.queue.splice(0);
      for (const { from, data } of batch) {
        for (const peer of DeferredBroadcastChannel.peers) {
          if (peer !== from) peer.onmessage?.({ data } as MessageEvent);
        }
      }
    }
  }
}

class FakeSession implements PresenceMeshSession {
  peers: RtcPeerDescriptor[] = [];

  broadcasts: PresenceEnvelope[] = [];

  sentTo: Array<{ peerId: string; envelope: PresenceEnvelope }> = [];

  joinCalls = 0;

  leaveCalls = 0;

  failJoin = false;

  /** Peer ids with an open data channel. */
  linked = new Set<string>();

  private readonly listeners = new Set<(event: PresenceMeshEvent) => void>();

  async join(): Promise<{ peerId: string; superseded?: true }> {
    this.joinCalls += 1;
    if (this.failJoin) throw new Error("join failed");
    return { peerId: "alice-abc123" };
  }

  async leave(): Promise<void> {
    this.leaveCalls += 1;
  }

  broadcast(envelope: PresenceEnvelope): void {
    this.broadcasts.push(envelope);
  }

  sendTo(peerId: string, envelope: PresenceEnvelope): void {
    this.sentTo.push({ peerId, envelope });
  }

  /** Room wakes sent (#2982). */
  roomSends: Array<{ room: string; envelope: PresenceEnvelope; self: string }> = [];

  sendToRoom(room: string, envelope: PresenceEnvelope, self: string): void {
    this.roomSends.push({ room, envelope, self });
  }

  /** Users with a peer per room, for the collaborator relay. */
  roomUsers = new Map<string, string[]>();

  hasPeerInRoom(room: string, username: string): boolean {
    return this.roomUsers.get(room)?.includes(username) ?? false;
  }

  getRoomPeers(): RtcPeerDescriptor[] {
    return this.peers;
  }

  isLinked(peerId: string): boolean {
    return this.linked.has(peerId);
  }

  onEvent(listener: (event: PresenceMeshEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  emit(event: PresenceMeshEvent): void {
    for (const listener of this.listeners) listener(event);
  }
}

class FakeVisibility implements PresenceVisibilityPort {
  state: DocumentVisibilityState = "visible";

  private readonly listeners = new Set<() => void>();

  getState = (): DocumentVisibilityState => this.state;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  setState(state: DocumentVisibilityState): void {
    this.state = state;
    for (const listener of this.listeners) listener();
  }
}

function flushMicrotasks(): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
}

type SetupOptions = {
  joinMode?: "eager" | "lazy";
  visibility?: FakeVisibility | null;
  now?: () => number;
  typingTtlMs?: number;
  channelTypingTtlMs?: number;
};

function setup(options: SetupOptions = {}) {
  const session = new FakeSession();
  const store = createPresenceStore({
    createSession: () => session,
    joinMode: options.joinMode ?? "eager",
    visibility: options.visibility ?? null,
    now: options.now,
    typingTtlMs: options.typingTtlMs,
    channelTypingTtlMs: options.channelTypingTtlMs,
  });
  return { session, store };
}

const SELF = { username: "alice", displayName: "Alice" };

describe("PresenceStore join timing", () => {
  it("joins eagerly on start in eager mode", async () => {
    resetPrincipalLinkRegistryForTests();
    const { session, store } = setup({ joinMode: "eager" });
    store.start(SELF);
    expect(store.getSnapshot().status).toBe("joining");
    await flushMicrotasks();
    expect(session.joinCalls).toBe(1);
    expect(store.getSnapshot().status).toBe("online");
    expect(store.getSnapshot().selfUsername).toBe("alice");
    expect(getPrincipalLinkRegistry().hasPrincipalJoinAttempted()).toBe(true);
  });

  it("defers the join until the tab becomes visible in lazy mode", async () => {
    const visibility = new FakeVisibility();
    visibility.state = "hidden";
    const { session, store } = setup({ joinMode: "lazy", visibility });

    store.start(SELF);
    await flushMicrotasks();
    expect(session.joinCalls).toBe(0);
    expect(store.getSnapshot().status).toBe("waiting");

    visibility.setState("visible");
    await flushMicrotasks();
    expect(session.joinCalls).toBe(1);
    expect(store.getSnapshot().status).toBe("online");
  });

  it("joins immediately in lazy mode when the tab is already visible", async () => {
    const visibility = new FakeVisibility();
    const { session, store } = setup({ joinMode: "lazy", visibility });
    store.start(SELF);
    await flushMicrotasks();
    expect(session.joinCalls).toBe(1);
  });

  it("retries a failed lazy join on the next resume", async () => {
    const visibility = new FakeVisibility();
    visibility.state = "hidden";
    const { session, store } = setup({ joinMode: "lazy", visibility });
    session.failJoin = true;

    store.start(SELF);
    visibility.setState("visible");
    await flushMicrotasks();
    expect(session.joinCalls).toBe(1);
    expect(store.getSnapshot().status).toBe("waiting");

    session.failJoin = false;
    visibility.setState("hidden");
    visibility.setState("visible");
    await flushMicrotasks();
    expect(session.joinCalls).toBe(2);
    expect(store.getSnapshot().status).toBe("online");
  });

  it("marks an eager join failure as error", async () => {
    const { session, store } = setup({ joinMode: "eager" });
    session.failJoin = true;
    store.start(SELF);
    await flushMicrotasks();
    expect(store.getSnapshot().status).toBe("error");
  });

  it("records the join attempt when the presence join throws", async () => {
    resetPrincipalLinkRegistryForTests();
    const { session, store } = setup({ joinMode: "eager" });
    session.failJoin = true;

    store.start(SELF);
    await flushMicrotasks();

    // Collab waits PRINCIPAL_JOIN_WAIT_MS for this flag; a failed join must not
    // leave every document stalled for the full timeout.
    expect(getPrincipalLinkRegistry().hasPrincipalJoinAttempted()).toBe(true);
  });
});

/** Mesh session whose `join` stays pending until the test resolves it. */
class HandResolvedSession extends FakeSession {
  private resolveHeldJoin: ((value: { peerId: string; superseded?: true }) => void) | null = null;

  async join(): Promise<{ peerId: string; superseded?: true }> {
    this.joinCalls += 1;
    return new Promise((resolve) => {
      this.resolveHeldJoin = resolve;
    });
  }

  resolveJoin(result: { peerId: string; superseded?: true }): void {
    const resolve = this.resolveHeldJoin;
    if (!resolve) throw new Error("join was not waiting");
    this.resolveHeldJoin = null;
    resolve(result);
  }
}

function privateJoined(store: object): boolean {
  return (store as unknown as { joined: boolean }).joined;
}

describe("PresenceStore role transitions", () => {
  it("keeps the newer become when a stale resign's leave settles late", async () => {
    let releaseLeave: () => void = () => {};
    const sessions: FakeSession[] = [];
    const createSession = () => {
      const session = new FakeSession();
      if (sessions.length === 0) {
        session.leave = () =>
          new Promise<void>((resolve) => {
            releaseLeave = resolve;
          });
      }
      sessions.push(session);
      return session;
    };
    const store = createPresenceStore({ createSession, joinMode: "eager", visibility: null });
    store.start(SELF);
    const internals = store as unknown as {
      onResignLeader(): Promise<void>;
      onBecomeLeader(): Promise<void>;
      session: unknown;
      followerSession: unknown;
    };

    const resign = internals.onResignLeader();
    const become = internals.onBecomeLeader();
    await flushMicrotasks();
    releaseLeave();
    await Promise.all([resign, become]);

    expect(sessions).toHaveLength(2);
    expect(internals.session).toBe(sessions[1]);
    expect(internals.followerSession).toBeNull();
  });
});

describe("PresenceStore superseded join", () => {
  it("ignores a join that resolves after onResignLeader replaces the session", async () => {
    const session = new HandResolvedSession();
    const store = createPresenceStore({
      createSession: () => session,
      joinMode: "eager",
      visibility: null,
    });
    store.start(SELF);
    expect(store.getSnapshot().status).toBe("joining");

    await (store as unknown as { onResignLeader(): Promise<void> }).onResignLeader();
    session.resolveJoin({ peerId: "stale-peer" });
    await flushMicrotasks();

    expect(privateJoined(store)).toBe(false);
    expect(store.getSnapshot().status).toBe("waiting");
  });

  it("treats a superseded join as not joined while the session is unchanged", async () => {
    const session = new HandResolvedSession();
    const store = createPresenceStore({
      createSession: () => session,
      joinMode: "eager",
      visibility: null,
    });
    store.start(SELF);
    expect(store.getSnapshot().status).toBe("joining");

    session.resolveJoin({ peerId: "", superseded: true });
    await flushMicrotasks();

    expect(privateJoined(store)).toBe(false);
    expect(store.getSnapshot().status).toBe("waiting");
  });
});

describe("PresenceStore roster", () => {
  it("builds the coworker roster from mesh roster events, keyed on username", async () => {
    const { session, store } = setup();
    store.start(SELF);
    await flushMicrotasks();

    session.peers = [
      { id: "bob-aaa111", name: "Bob", user: "bob" },
      { id: "carol-bbb222", name: "Carol", user: "carol" },
    ];
    session.emit({ type: "roster" });

    expect(store.getSnapshot().roster).toEqual([
      { username: "bob", name: "Bob", status: "online" },
      { username: "carol", name: "Carol", status: "online" },
    ]);
  });

  it("excludes self and merges multi-tab sessions of the same user", async () => {
    const { session, store } = setup();
    store.start(SELF);
    await flushMicrotasks();

    session.peers = [
      { id: "alice-tab222", name: "Alice", user: "alice" },
      { id: "bob-aaa111", name: "Bob", user: "bob" },
      { id: "bob-ccc333", name: "Bob", user: "bob" },
    ];
    session.emit({ type: "roster" });

    expect(store.getSnapshot().roster).toEqual([
      { username: "bob", name: "Bob", status: "online" },
    ]);
  });

  it("reports away only when every session of a user is away", async () => {
    const { session, store } = setup();
    store.start(SELF);
    await flushMicrotasks();

    session.peers = [
      { id: "bob-aaa111", name: "Bob", user: "bob" },
      { id: "bob-ccc333", name: "Bob", user: "bob" },
    ];
    session.emit({ type: "roster" });
    session.emit({
      type: "envelope",
      peerId: "bob-aaa111",
      envelope: { v: 1, kind: "presence", status: "away" },
    });
    expect(store.getSnapshot().roster[0]?.status).toBe("online");

    session.emit({
      type: "envelope",
      peerId: "bob-ccc333",
      envelope: { v: 1, kind: "presence", status: "away" },
    });
    expect(store.getSnapshot().roster[0]?.status).toBe("away");
  });

  it("discloses own status to a newly linked peer", async () => {
    const { session, store } = setup();
    store.start(SELF);
    await flushMicrotasks();

    store.setAway(true);
    session.emit({ type: "dc-open", peerId: "bob-aaa111" });

    expect(session.sentTo).toEqual([
      { peerId: "bob-aaa111", envelope: { v: 1, kind: "presence", status: "away" } },
    ]);
  });
});

describe("PresenceStore mesh linked (#1943)", () => {
  it("is linked only by an open data channel to another user", async () => {
    const { session, store } = setup();
    expect(store.meshLinked()).toBe(false);
    store.start(SELF);
    await flushMicrotasks();

    session.peers = [
      { id: "alice-other-tab", name: "Alice", user: "alice" },
      { id: "bob-aaa111", name: "Bob", user: "bob" },
    ];
    session.emit({ type: "roster" });
    expect(store.meshLinked()).toBe(false);

    // Own other browser: it sends no check-now, so it does not count.
    session.linked.add("alice-other-tab");
    session.emit({ type: "dc-open", peerId: "alice-other-tab" });
    expect(store.meshLinked()).toBe(false);

    session.linked.add("bob-aaa111");
    session.emit({ type: "dc-open", peerId: "bob-aaa111" });
    expect(store.meshLinked()).toBe(true);

    await store.stop();
    expect(store.meshLinked()).toBe(false);
  });

  it("tells subscribers when the link state changes, not on other snapshot changes", async () => {
    const { session, store } = setup();
    store.start(SELF);
    await flushMicrotasks();
    const listener = vi.fn();
    store.subscribeMeshLinked(listener);

    // Bob online but not linked: still unlinked, and the room is no longer complete (#2984).
    session.peers = [{ id: "bob-aaa111", name: "Bob", user: "bob" }];
    session.emit({ type: "roster" });
    expect(listener).toHaveBeenCalledTimes(1);
    session.emit({ type: "roster" });
    expect(listener).toHaveBeenCalledTimes(1);

    session.linked.add("bob-aaa111");
    session.emit({ type: "dc-open", peerId: "bob-aaa111" });
    session.emit({ type: "roster" });
    expect(listener).toHaveBeenCalledTimes(2);

    session.linked.delete("bob-aaa111");
    session.emit({ type: "roster" });
    expect(listener).toHaveBeenCalledTimes(3);
  });
});

describe("PresenceStore mesh complete (#2984)", () => {
  it("is complete only while every other user's peer in the room is linked", async () => {
    const { session, store } = setup();
    expect(store.meshComplete()).toBe(true);
    store.start(SELF);
    await flushMicrotasks();
    expect(store.meshComplete()).toBe(true);

    session.peers = [
      { id: "alice-other-tab", name: "Alice", user: "alice" },
      { id: "bob-aaa111", name: "Bob", user: "bob" },
      { id: "carol-bbb222", name: "Carol", user: "carol" },
    ];
    session.emit({ type: "roster" });
    expect(store.meshComplete()).toBe(false);

    session.linked.add("bob-aaa111");
    session.emit({ type: "dc-open", peerId: "bob-aaa111" });
    expect(store.meshLinked()).toBe(true);
    expect(store.meshComplete()).toBe(false);

    // Own other browser does not count; Carol does.
    session.linked.add("carol-bbb222");
    session.emit({ type: "dc-open", peerId: "carol-bbb222" });
    expect(store.meshComplete()).toBe(true);
  });

  it("is not complete in a full room (32 peers with this browser), even with every peer linked", async () => {
    const room = Object.assign(new FakeSession(), {
      ownPeers: () => [],
      setSteadyScale: () => {},
    });
    const team = new TeamPresenceSession({ createRoomSession: () => room });
    team.setRooms(["groups.design"]);
    const store = createPresenceStore({
      createSession: () => team,
      joinMode: "eager",
      visibility: null,
    });
    store.start(SELF);
    await flushMicrotasks();

    room.peers = Array.from({ length: 30 }, (_, i) => ({
      id: `p${i}`,
      name: `User ${i}`,
      user: `user${i}`,
    }));
    for (const p of room.peers) room.linked.add(p.id);
    room.emit({ type: "roster" });
    expect(store.meshComplete()).toBe(true);

    room.peers = [...room.peers, { id: "p30", name: "User 30", user: "user30" }];
    room.linked.add("p30");
    room.emit({ type: "roster" });
    expect(store.meshLinked()).toBe(true);
    expect(store.meshComplete()).toBe(false);
  });

  it("tells link subscribers when completeness changes while the link holds", async () => {
    const { session, store } = setup();
    store.start(SELF);
    await flushMicrotasks();
    session.peers = [{ id: "bob-aaa111", name: "Bob", user: "bob" }];
    session.linked.add("bob-aaa111");
    session.emit({ type: "dc-open", peerId: "bob-aaa111" });
    const listener = vi.fn();
    store.subscribeMeshLinked(listener);

    session.peers = [...session.peers, { id: "carol-bbb222", name: "Carol", user: "carol" }];
    session.emit({ type: "roster" });
    expect(store.meshLinked()).toBe(true);
    expect(listener).toHaveBeenCalledTimes(1);

    session.linked.add("carol-bbb222");
    session.emit({ type: "dc-open", peerId: "carol-bbb222" });
    expect(listener).toHaveBeenCalledTimes(2);
  });
});

describe("PresenceStore envelope routing", () => {
  async function online() {
    const now = { value: 1000 };
    const result = setup({ now: () => now.value, typingTtlMs: 100 });
    result.store.start(SELF);
    await flushMicrotasks();
    result.session.peers = [{ id: "bob-aaa111", name: "Bob", user: "bob" }];
    result.session.emit({ type: "roster" });
    return { ...result, now };
  }

  it("routes chat envelopes into the chat log with the roster identity", async () => {
    const { session, store } = await online();

    session.emit({
      type: "envelope",
      peerId: "bob-aaa111",
      envelope: { v: 1, kind: "chat", id: "bob:1", body: "hello", ts: 42 },
    });

    expect(store.getSnapshot().chat).toEqual([
      { id: "bob:1", fromUsername: "bob", fromName: "Bob", body: "hello", ts: 42, isSelf: false },
    ]);
  });

  it("ignores duplicate chat envelopes by id", async () => {
    const { session, store } = await online();
    const envelope = { v: 1, kind: "chat", id: "bob:1", body: "hello", ts: 42 } as const;
    session.emit({ type: "envelope", peerId: "bob-aaa111", envelope });
    session.emit({ type: "envelope", peerId: "bob-aaa111", envelope });
    expect(store.getSnapshot().chat).toHaveLength(1);
  });

  it("tracks typing indicators and clears them on chat arrival", async () => {
    const { session, store } = await online();

    session.emit({
      type: "envelope",
      peerId: "bob-aaa111",
      envelope: { v: 1, kind: "typing" },
    });
    expect(store.getSnapshot().typingUsernames).toEqual(["bob"]);

    session.emit({
      type: "envelope",
      peerId: "bob-aaa111",
      envelope: { v: 1, kind: "chat", id: "bob:2", body: "done", ts: 43 },
    });
    expect(store.getSnapshot().typingUsernames).toEqual([]);
  });

  it("expires typing indicators after the ttl", async () => {
    vi.useFakeTimers();
    try {
      const session = new FakeSession();
      let nowValue = 1000;
      const store = createPresenceStore({
        createSession: () => session,
        joinMode: "eager",
        visibility: null,
        now: () => nowValue,
        typingTtlMs: 100,
      });
      store.start(SELF);
      await vi.runAllTimersAsync();
      session.peers = [{ id: "bob-aaa111", name: "Bob", user: "bob" }];
      session.emit({ type: "roster" });

      session.emit({ type: "envelope", peerId: "bob-aaa111", envelope: { v: 1, kind: "typing" } });
      expect(store.getSnapshot().typingUsernames).toEqual(["bob"]);

      nowValue += 200;
      await vi.advanceTimersByTimeAsync(200);
      expect(store.getSnapshot().typingUsernames).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("sends chat as a broadcast envelope and appends it locally as self", async () => {
    const { session, store } = await online();

    store.sendChat("  hi all  ");

    expect(session.broadcasts).toContainEqual(
      expect.objectContaining({ v: 1, kind: "chat", body: "hi all" }),
    );
    const chat = store.getSnapshot().chat;
    expect(chat).toHaveLength(1);
    expect(chat[0]).toMatchObject({
      fromUsername: "alice",
      fromName: "Alice",
      body: "hi all",
      isSelf: true,
    });
  });

  it("broadcasts typing and away transitions", async () => {
    const { session, store } = await online();

    store.sendTyping();
    store.setAway(true);
    store.setAway(true); // no duplicate broadcast for unchanged status

    expect(session.broadcasts).toEqual([
      { v: 1, kind: "typing" },
      { v: 1, kind: "presence", status: "away" },
    ]);
  });

  it("does not send chat or typing before the join completed", () => {
    const visibility = new FakeVisibility();
    visibility.state = "hidden";
    const { session, store } = setup({ joinMode: "lazy", visibility });
    store.start(SELF);

    store.sendChat("hello");
    store.sendTyping();

    expect(session.broadcasts).toEqual([]);
    expect(store.getSnapshot().chat).toEqual([]);
  });
});

describe("PresenceStore channel typing", () => {
  async function online(overrides: SetupOptions = {}) {
    const now = { value: 1000 };
    const result = setup({ now: () => now.value, channelTypingTtlMs: 100, ...overrides });
    result.store.start(SELF);
    await flushMicrotasks();
    result.session.peers = [
      { id: "bob-aaa111", name: "Bob", user: "bob" },
      { id: "carol-bbb222", name: "Carol", user: "carol" },
    ];
    result.session.emit({ type: "roster" });
    return { ...result, now };
  }

  it("tracks per-channel typing usernames and keeps channels isolated", async () => {
    const { session, store } = await online();

    session.emit({
      type: "envelope",
      peerId: "bob-aaa111",
      envelope: { v: 1, kind: "typing", channel: "channel-general" },
    });
    session.emit({
      type: "envelope",
      peerId: "carol-bbb222",
      envelope: { v: 1, kind: "typing", channel: "channel-random" },
    });

    expect(store.getSnapshot().channelTyping).toEqual({
      "channel-general": ["bob"],
      "channel-random": ["carol"],
    });
    // Workspace-wide typing is untouched by channel-scoped signals.
    expect(store.getSnapshot().typingUsernames).toEqual([]);
  });

  it("clears a typist on an explicit stop envelope", async () => {
    const { session, store } = await online();
    session.emit({
      type: "envelope",
      peerId: "bob-aaa111",
      envelope: { v: 1, kind: "typing", channel: "channel-general" },
    });
    session.emit({
      type: "envelope",
      peerId: "bob-aaa111",
      envelope: { v: 1, kind: "typing", channel: "channel-general", stop: true },
    });
    expect(store.getSnapshot().channelTyping).toEqual({});
  });

  it("expires channel typing after the ttl", async () => {
    vi.useFakeTimers();
    try {
      const session = new FakeSession();
      let nowValue = 1000;
      const store = createPresenceStore({
        createSession: () => session,
        joinMode: "eager",
        visibility: null,
        now: () => nowValue,
        channelTypingTtlMs: 100,
      });
      store.start(SELF);
      await vi.runAllTimersAsync();
      session.peers = [{ id: "bob-aaa111", name: "Bob", user: "bob" }];
      session.emit({ type: "roster" });

      session.emit({
        type: "envelope",
        peerId: "bob-aaa111",
        envelope: { v: 1, kind: "typing", channel: "channel-general" },
      });
      expect(store.getSnapshot().channelTyping).toEqual({ "channel-general": ["bob"] });

      nowValue += 200;
      await vi.advanceTimersByTimeAsync(200);
      expect(store.getSnapshot().channelTyping).toEqual({});
    } finally {
      vi.useRealTimers();
    }
  });

  it("ignores channel typing from own username (other tab)", async () => {
    const { session, store } = await online();
    session.peers = [...session.peers, { id: "alice-tab222", name: "Alice", user: "alice" }];
    session.emit({
      type: "envelope",
      peerId: "alice-tab222",
      envelope: { v: 1, kind: "typing", channel: "channel-general" },
    });
    expect(store.getSnapshot().channelTyping).toEqual({});
  });

  it("broadcasts channel typing and stop envelopes once joined, never before", async () => {
    const { session, store } = await online();

    store.sendChannelTyping("channel-general");
    store.stopChannelTyping("channel-general");

    expect(session.broadcasts).toEqual([
      { v: 1, kind: "typing", channel: "channel-general" },
      { v: 1, kind: "typing", channel: "channel-general", stop: true },
    ]);

    const visibility = new FakeVisibility();
    visibility.state = "hidden";
    const unjoined = setup({ joinMode: "lazy", visibility });
    unjoined.store.start(SELF);
    unjoined.store.sendChannelTyping("channel-general");
    unjoined.store.stopChannelTyping("channel-general");
    expect(unjoined.session.broadcasts).toEqual([]);
  });
});

describe("PresenceStore lifecycle", () => {
  it("stop leaves the room and resets the snapshot", async () => {
    const { session, store } = setup();
    store.start(SELF);
    await flushMicrotasks();
    session.peers = [{ id: "bob-aaa111", name: "Bob", user: "bob" }];
    session.emit({ type: "roster" });

    await store.stop();

    expect(session.leaveCalls).toBe(1);
    expect(store.getSnapshot()).toMatchObject({ status: "idle", roster: [], chat: [] });
  });

  it("notifies subscribers on snapshot changes", async () => {
    const { session, store } = setup();
    const listener = vi.fn();
    store.subscribe(listener);

    store.start(SELF);
    await flushMicrotasks();
    listener.mockClear();

    session.peers = [{ id: "bob-aaa111", name: "Bob", user: "bob" }];
    session.emit({ type: "roster" });
    expect(listener).toHaveBeenCalled();
    expect(store.getSnapshot().roster).toHaveLength(1);
  });
});

describe("PresenceStore Meet fanout", () => {
  const channelMessage = {
    v: 1 as const,
    kind: "channel-message" as const,
    message: {
      id: "01ARZ3NDEKTSV4RRFFQ69G5FAV",
      channelId: "dm:alice",
      authorId: "bob",
      authorName: "Bob",
      body: "hi",
      createdAt: 1_700_000_000_000,
      parentId: null,
    },
  };

  async function online() {
    const result = setup();
    result.store.start(SELF);
    await flushMicrotasks();
    result.session.peers = [
      { id: "bob-aaa111", name: "Bob", user: "bob" },
      { id: "bob-tab222", name: "Bob", user: "bob" },
      { id: "carol-ccc333", name: "Carol", user: "carol" },
    ];
    result.session.emit({ type: "roster" });
    return result;
  }

  it("sendToUsernames targets every live peer for those usernames and never broadcasts", async () => {
    const { session, store } = await online();
    store.sendToUsernames(["bob", "alice"], channelMessage);
    expect(session.broadcasts).toEqual([]);
    expect(session.sentTo.map((row) => row.peerId).sort()).toEqual(["bob-aaa111", "bob-tab222"]);
    expect(session.sentTo[0]?.envelope).toEqual(channelMessage);
  });

  it("sendToUsernames matches peer usernames case-insensitively", async () => {
    const { session, store } = await online();
    store.sendToUsernames(["Bob"], channelMessage);
    expect(session.sentTo.map((row) => row.peerId).sort()).toEqual(["bob-aaa111", "bob-tab222"]);
  });

  it("emits inbound channel-message when authorId matches the sender username", async () => {
    const { session, store } = await online();
    const listener = vi.fn();
    store.subscribeMeetFanout(listener);
    session.emit({ type: "envelope", peerId: "bob-aaa111", envelope: channelMessage });
    expect(listener).toHaveBeenCalledWith({
      kind: "channel-message",
      senderUsername: "bob",
      message: channelMessage.message,
    });
  });

  it("drops channel-message when authorId does not match the sender", async () => {
    const { session, store } = await online();
    const listener = vi.fn();
    store.subscribeMeetFanout(listener);
    session.emit({
      type: "envelope",
      peerId: "bob-aaa111",
      envelope: {
        ...channelMessage,
        message: { ...channelMessage.message, authorId: "mallory" },
      },
    });
    expect(listener).not.toHaveBeenCalled();
  });

  it("emits inbound call-active", async () => {
    const { session, store } = await online();
    const listener = vi.fn();
    store.subscribeMeetFanout(listener);
    session.emit({
      type: "envelope",
      peerId: "bob-aaa111",
      envelope: { v: 1, kind: "call-active", channel: "chat-general", active: true },
    });
    expect(listener).toHaveBeenCalledWith({
      kind: "call-active",
      senderUsername: "bob",
      channel: "chat-general",
      active: true,
    });
    session.emit({
      type: "envelope",
      peerId: "bob-aaa111",
      envelope: {
        v: 1,
        kind: "call-active",
        channel: "chat-general",
        active: true,
        audioOnly: true,
      },
    });
    expect(listener).toHaveBeenCalledWith({
      kind: "call-active",
      senderUsername: "bob",
      channel: "chat-general",
      active: true,
      audioOnly: true,
    });
  });

  it("emits inbound patch, destroy, and reaction", async () => {
    const { session, store } = await online();
    const listener = vi.fn();
    store.subscribeMeetFanout(listener);
    session.emit({
      type: "envelope",
      peerId: "bob-aaa111",
      envelope: {
        v: 1,
        kind: "channel-message-patch",
        id: "m1",
        channel: "chat-general",
        body: "edited",
        editedAt: 2,
      },
    });
    session.emit({
      type: "envelope",
      peerId: "bob-aaa111",
      envelope: { v: 1, kind: "channel-message-destroy", id: "m1", channel: "chat-general" },
    });
    session.emit({
      type: "envelope",
      peerId: "bob-aaa111",
      envelope: {
        v: 1,
        kind: "channel-reaction",
        messageId: "m1",
        channel: "chat-general",
        emoji: "👍",
        on: true,
      },
    });
    expect(listener).toHaveBeenCalledTimes(3);
    expect(listener.mock.calls.map((call) => call[0].kind)).toEqual([
      "channel-message-patch",
      "channel-message-destroy",
      "channel-reaction",
    ]);
  });

  it("emits an inbound check-now from a known peer, never from self or a stranger", async () => {
    const { session, store } = await online();
    const listener = vi.fn();
    store.subscribeCheckNow(listener);
    session.emit({ type: "envelope", peerId: "bob-aaa111", envelope: { v: 1, kind: "check-now" } });
    session.emit({ type: "envelope", peerId: "ghost-999", envelope: { v: 1, kind: "check-now" } });
    session.peers.push({ id: "alice-other", name: "Alice", user: "alice" });
    session.emit({
      type: "envelope",
      peerId: "alice-other",
      envelope: { v: 1, kind: "check-now" },
    });
    expect(listener).toHaveBeenCalledTimes(1);
  });
});

describe("PresenceStore check-now send", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("sends a targeted check-now to every tab of the users, throttled per user", async () => {
    vi.useFakeTimers();
    const { session, store } = setup();
    store.start(SELF);
    await vi.advanceTimersByTimeAsync(0);
    session.peers = [
      { id: "bob-aaa111", name: "Bob", user: "bob" },
      { id: "bob-tab222", name: "Bob", user: "bob" },
      { id: "carol-ccc333", name: "Carol", user: "carol" },
    ];
    session.emit({ type: "roster" });

    store.sendCheckNow(["bob", "alice"]);
    store.sendCheckNow(["bob"]);
    store.sendCheckNow(["carol"]);
    expect(session.broadcasts).toEqual([]);
    expect(session.sentTo.map((row) => row.peerId).sort()).toEqual([
      "bob-aaa111",
      "bob-tab222",
      "carol-ccc333",
    ]);
    expect(session.sentTo.every((row) => row.envelope.kind === "check-now")).toBe(true);

    // The second write to bob goes out once the 2 s window ends.
    await vi.advanceTimersByTimeAsync(2_000);
    expect(session.sentTo.map((row) => row.peerId).sort()).toEqual([
      "bob-aaa111",
      "bob-aaa111",
      "bob-tab222",
      "bob-tab222",
      "carol-ccc333",
    ]);
  });

  it("sends nothing before the mesh is joined", () => {
    const { session, store } = setup();
    store.sendCheckNow(["bob"]);
    expect(session.sentTo).toEqual([]);
  });
});

describe("PresenceStore cross-window leadership", () => {
  beforeEach(() => {
    MockBroadcastChannel.peers = [];
    Reflect.deleteProperty(globalThis, "BroadcastChannel");
    vi.stubGlobal("BroadcastChannel", MockBroadcastChannel);
    resetPrincipalLinkRegistryForTests();
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    MockBroadcastChannel.peers = [];
  });

  async function settle(): Promise<void> {
    // Grace timer + promise chains from onBecomeLeader → joinNow (avoid setTimeout(0)
    // flushMicrotasks, which deadlocks under fake timers).
    await vi.advanceTimersByTimeAsync(PRINCIPAL_ELECTION_GRACE_MS);
    await drain();
  }

  async function drain(): Promise<void> {
    await Promise.resolve();
    await Promise.resolve();
  }

  function setupLeaderPair(wakeRelayTeamRoomOf?: (room: string) => string | null) {
    const sessions: FakeSession[] = [];
    const createSession = () => {
      const session = new FakeSession();
      sessions.push(session);
      return session;
    };
    const storeA = createPresenceStore({
      createSession,
      joinMode: "eager",
      visibility: null,
      crossWindowLeader: true,
      createTabCoordinator: (handlers) => new PrincipalTabCoordinator(handlers, "tab-a"),
      wakeRelayTeamRoomOf,
    });
    const storeB = createPresenceStore({
      createSession,
      joinMode: "eager",
      visibility: null,
      crossWindowLeader: true,
      createTabCoordinator: (handlers) => new PrincipalTabCoordinator(handlers, "tab-b"),
      wakeRelayTeamRoomOf,
    });
    return { storeA, storeB, sessions };
  }

  it("only the sticky leader dials the principal session", async () => {
    const { storeA, storeB, sessions } = setupLeaderPair();
    storeA.start(SELF);
    storeB.start(SELF);
    await settle();

    expect(storeA.meshLeader).toBe(true);
    expect(storeB.meshLeader).toBe(false);
    expect(sessions).toHaveLength(1);
    expect(sessions[0]?.joinCalls).toBe(1);
    expect(storeA.getSnapshot().status).toBe("online");
    // Leader join relays an (empty) roster snapshot → follower goes online without dialing.
    expect(storeB.getSnapshot().status).toBe("online");
  });

  it("hands a tab that opens later the leader's roster at once", async () => {
    const { storeA, storeB, sessions } = setupLeaderPair();
    storeA.start(SELF);
    await settle();
    const leaderSession = sessions[0]!;
    leaderSession.peers = [{ id: "bob-aaa111", name: "Bob", user: "bob" }];
    leaderSession.emit({ type: "roster" });
    await drain();

    // No roster change after B opens: before, B waited for the next one, and
    // Docs/Sheets in B waited 8 s for it before joining their own mesh.
    storeB.start(SELF);
    await settle();

    expect(storeB.meshLeader).toBe(false);
    expect(sessions).toHaveLength(1);
    expect(storeB.getSnapshot().status).toBe("online");
    expect(storeB.getSnapshot().roster).toEqual([
      { username: "bob", name: "Bob", status: "online" },
    ]);
  });

  it("proxies follower chat through the leader mesh session", async () => {
    const { storeA, storeB, sessions } = setupLeaderPair();
    storeA.start(SELF);
    storeB.start(SELF);
    await settle();

    const leaderSession = sessions[0]!;
    leaderSession.peers = [{ id: "bob-aaa111", name: "Bob", user: "bob" }];
    leaderSession.emit({ type: "roster" });
    await drain();

    expect(storeB.getSnapshot().status).toBe("online");
    expect(storeB.getSnapshot().roster).toEqual([
      { username: "bob", name: "Bob", status: "online" },
    ]);

    storeB.sendChat("from follower");
    await drain();

    expect(
      leaderSession.broadcasts.some((e) => e.kind === "chat" && e.body === "from follower"),
    ).toBe(true);
    expect(storeB.getSnapshot().chat[0]).toMatchObject({
      body: "from follower",
      isSelf: true,
    });
  });

  it("sends a follower's check-now through the leader mesh session", async () => {
    const { storeA, storeB, sessions } = setupLeaderPair();
    storeA.start(SELF);
    storeB.start(SELF);
    await settle();

    const leaderSession = sessions[0]!;
    leaderSession.peers = [{ id: "bob-aaa111", name: "Bob", user: "bob" }];
    leaderSession.emit({ type: "roster" });
    await drain();

    storeB.sendCheckNow(["bob"]);
    await drain();

    expect(sessions).toHaveLength(1);
    expect(leaderSession.sentTo).toEqual([
      { peerId: "bob-aaa111", envelope: { v: 1, kind: "check-now" } },
    ]);
  });

  it("sends a follower's room wake through the leader mesh session (#2982)", async () => {
    const { storeA, storeB, sessions } = setupLeaderPair();
    storeA.start(SELF);
    storeB.start(SELF);
    await settle();

    storeB.sendRoomWake("groups.studio");
    storeB.sendRoomWake("f_not-a-presence-room");
    await drain();

    expect(sessions).toHaveLength(1);
    expect(sessions[0]!.roomSends).toEqual([
      { room: "groups.studio", envelope: { v: 1, kind: "check-now" }, self: SELF.username },
    ]);
  });

  it("hands an inbound wake's room and sender to every window; only the leader relays (#2982)", async () => {
    const { storeA, storeB, sessions } = setupLeaderPair((room) =>
      room === "projects.p1" ? "groups.studio" : null,
    );
    storeA.start(SELF);
    storeB.start(SELF);
    await settle();
    const leaderWakes = vi.fn();
    const followerWakes = vi.fn();
    storeA.subscribeCheckNow(leaderWakes);
    storeB.subscribeCheckNow(followerWakes);

    const leaderSession = sessions[0]!;
    leaderSession.peers = [{ id: "carol-1", name: "Carol", user: "carol" }];
    leaderSession.emit({ type: "roster" });
    await drain();
    leaderSession.emit({
      type: "envelope",
      peerId: "carol-1",
      envelope: { v: 1, kind: "check-now" },
      room: "projects.p1",
    });
    await drain();

    expect(leaderWakes).toHaveBeenCalledWith({
      room: "projects.p1",
      sender: "carol",
      heardOnOwnMesh: true,
    });
    expect(followerWakes).toHaveBeenCalledWith({
      room: "projects.p1",
      sender: "carol",
      heardOnOwnMesh: false,
    });
    // One relay for the browser, from the window that dials the mesh.
    expect(leaderSession.roomSends.map((send) => send.room)).toEqual(["groups.studio"]);
  });

  it("a follower window knows whether the leader's mesh is linked (#1943)", async () => {
    const { storeA, storeB, sessions } = setupLeaderPair();
    storeA.start(SELF);
    storeB.start(SELF);
    await settle();
    const followerListener = vi.fn();
    storeB.subscribeMeshLinked(followerListener);

    const leaderSession = sessions[0]!;
    leaderSession.peers = [{ id: "bob-aaa111", name: "Bob", user: "bob" }];
    leaderSession.emit({ type: "roster" });
    await drain();
    expect(storeB.meshLinked()).toBe(false);
    expect(storeB.meshComplete()).toBe(false);
    const afterRoster = followerListener.mock.calls.length;

    leaderSession.linked.add("bob-aaa111");
    leaderSession.emit({ type: "dc-open", peerId: "bob-aaa111" });
    await drain();
    expect(storeA.meshLinked()).toBe(true);
    expect(storeB.meshLinked()).toBe(true);
    expect(storeB.meshComplete()).toBe(true);
    expect(followerListener).toHaveBeenCalledTimes(afterRoster + 1);

    leaderSession.linked.delete("bob-aaa111");
    leaderSession.emit({ type: "roster" });
    await drain();
    expect(storeB.meshLinked()).toBe(false);
    expect(followerListener).toHaveBeenCalledTimes(afterRoster + 2);
  });

  it("relays an inbound check-now to follower windows", async () => {
    const { storeA, storeB, sessions } = setupLeaderPair();
    storeA.start(SELF);
    storeB.start(SELF);
    await settle();

    const leaderSession = sessions[0]!;
    leaderSession.peers = [{ id: "bob-aaa111", name: "Bob", user: "bob" }];
    leaderSession.emit({ type: "roster" });
    await drain();
    const follower = vi.fn();
    storeB.subscribeCheckNow(follower);

    leaderSession.emit({
      type: "envelope",
      peerId: "bob-aaa111",
      envelope: { v: 1, kind: "check-now" },
    });
    await drain();

    expect(follower).toHaveBeenCalledTimes(1);
  });

  it("hands off the dial to a follower when the leader stops", async () => {
    const { storeA, storeB, sessions } = setupLeaderPair();
    storeA.start(SELF);
    storeB.start(SELF);
    await settle();
    expect(sessions).toHaveLength(1);

    await storeA.stop();
    await settle();

    expect(storeB.meshLeader).toBe(true);
    expect(sessions).toHaveLength(2);
    expect(sessions[1]?.joinCalls).toBe(1);
    expect(storeB.getSnapshot().status).toBe("online");
  });

  it("keeps leadership when the leader tab is hidden", async () => {
    const visibility = new FakeVisibility();
    const sessions: FakeSession[] = [];
    const storeA = createPresenceStore({
      createSession: () => {
        const session = new FakeSession();
        sessions.push(session);
        return session;
      },
      joinMode: "eager",
      visibility,
      crossWindowLeader: true,
      createTabCoordinator: (handlers) => new PrincipalTabCoordinator(handlers, "tab-a"),
    });
    const storeB = createPresenceStore({
      createSession: () => new FakeSession(),
      joinMode: "eager",
      visibility: null,
      crossWindowLeader: true,
      createTabCoordinator: (handlers) => new PrincipalTabCoordinator(handlers, "tab-b"),
    });

    storeA.start(SELF);
    storeB.start(SELF);
    await settle();

    visibility.setState("hidden");
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => "hidden",
    });
    document.dispatchEvent(new Event("visibilitychange"));
    await drain();

    expect(storeA.meshLeader).toBe(true);
    expect(storeB.meshLeader).toBe(false);
    expect(sessions).toHaveLength(1);
  });

  it("second tab does not join while leader is alive (async BC)", async () => {
    DeferredBroadcastChannel.peers = [];
    DeferredBroadcastChannel.queue = [];
    vi.stubGlobal("BroadcastChannel", DeferredBroadcastChannel);

    const sessions: FakeSession[] = [];
    const createSession = () => {
      const session = new FakeSession();
      sessions.push(session);
      return session;
    };
    const storeA = createPresenceStore({
      createSession,
      joinMode: "eager",
      visibility: null,
      crossWindowLeader: true,
      createTabCoordinator: (handlers) => new PrincipalTabCoordinator(handlers, "tab-a"),
    });
    const storeB = createPresenceStore({
      createSession,
      joinMode: "eager",
      visibility: null,
      crossWindowLeader: true,
      createTabCoordinator: (handlers) => new PrincipalTabCoordinator(handlers, "tab-b"),
    });

    storeA.start(SELF);
    DeferredBroadcastChannel.flush();
    await settle();
    DeferredBroadcastChannel.flush();
    expect(sessions).toHaveLength(1);
    expect(sessions[0]?.joinCalls).toBe(1);

    storeB.start(SELF);
    // Existing leader's isLeader ping arrives during B's grace — B must not dial.
    DeferredBroadcastChannel.flush();
    await settle();
    DeferredBroadcastChannel.flush();
    await Promise.resolve();
    await Promise.resolve();

    expect(storeA.meshLeader).toBe(true);
    expect(storeB.meshLeader).toBe(false);
    expect(sessions).toHaveLength(1);
    expect(sessions[0]?.joinCalls).toBe(1);
  });
});
