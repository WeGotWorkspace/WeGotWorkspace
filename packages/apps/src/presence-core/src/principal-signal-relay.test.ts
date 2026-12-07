/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MeshSdpExchange } from "@/lib/rtc/session/mesh-sdp-exchange";
import {
  PEER_LINK_ANSWER_WAIT_MS,
  PeerLinkSignal,
  type PeerLinkSignalHost,
} from "@/lib/rtc/session/peer-link-signal";
import type { RtcSignalEnvelope } from "@/lib/rtc/session/peer-link-signal-envelope";
import { PrincipalLinkRegistry } from "@/lib/rtc/session/principal-link-registry";
import type { RtcPeerDescriptor } from "@/lib/rtc/types";
import { createPresenceStore } from "@/presence-core/src/presence-store";
import type { PresenceMeshEvent, PresenceMeshSession } from "@/presence-core/src/presence-types";
import {
  PrincipalSignalRelay,
  type PrincipalSignalTabMessage,
} from "@/presence-core/src/principal-signal-relay";
import {
  PRINCIPAL_ELECTION_GRACE_MS,
  PrincipalTabCoordinator,
} from "@/presence-core/src/principal-tab-sync";

const applied = vi.hoisted(() => ({ calls: [] as string[] }));

vi.mock("@/lib/rtc/session/mesh-sdp-exchange", () => ({
  acceptMeshOffer: vi.fn(async (_exchange: unknown, from: string) => {
    applied.calls.push(`offer:${from}`);
  }),
  acceptMeshAnswer: vi.fn(async (_exchange: unknown, from: string) => {
    applied.calls.push(`answer:${from}`);
  }),
  acceptMeshIce: vi.fn(async (_exchange: unknown, from: string) => {
    applied.calls.push(`ice:${from}`);
  }),
}));

const ROOM = "chat-1";

function frame(
  type: RtcSignalEnvelope["type"],
  extra: Partial<RtcSignalEnvelope> = {},
): RtcSignalEnvelope {
  return {
    v: 1,
    kind: "rtc-signal",
    channel: "meet",
    room: ROOM,
    from: "meet-bob",
    to: "meet-me",
    type,
    payload: type === "ice" ? { candidates: [] } : { type, sdp: `v=0 ${type}` },
    ...extra,
  };
}

/**
 * Leader and follower windows on a fake tab channel that routes like
 * `PrincipalTabCoordinator`: claims and outbound frames reach the leader only,
 * inbound frames reach the tab they name.
 */
function setupPair() {
  const leaderLinks = new PrincipalLinkRegistry();
  const followerLinks = new PrincipalLinkRegistry();
  const wire: PrincipalSignalTabMessage[] = [];
  const linkSends = new Map<string, unknown[]>([
    ["prin-bob", []],
    ["prin-eve", []],
  ]);
  leaderLinks.registerLink({
    username: "bob",
    principalPeerId: "prin-bob",
    send: (payload) => linkSends.get("prin-bob")?.push(payload),
  });
  leaderLinks.registerLink({
    username: "eve",
    principalPeerId: "prin-eve",
    send: (payload) => linkSends.get("prin-eve")?.push(payload),
  });
  const relays: Record<string, PrincipalSignalRelay> = {};
  const roles: Record<string, "leader" | "follower"> = { "tab-l": "leader", "tab-f": "follower" };
  const deliver = (message: PrincipalSignalTabMessage) => {
    wire.push(message);
    for (const [tabId, relay] of Object.entries(relays)) {
      if (tabId === message.fromTab) continue;
      if (message.type === "signal-in") {
        if (message.toTab === tabId && roles[tabId] === "follower") relay.handle(message);
      } else if (roles[tabId] === "leader") {
        relay.handle(message);
      }
    }
  };
  relays["tab-l"] = new PrincipalSignalRelay({
    registry: leaderLinks,
    tabId: "tab-l",
    post: deliver,
  });
  relays["tab-f"] = new PrincipalSignalRelay({
    registry: followerLinks,
    tabId: "tab-f",
    post: deliver,
  });
  relays["tab-l"].becomeLeader();
  relays["tab-f"].becomeFollower();
  relays["tab-f"].onLeaderRoster(["bob", "eve"]);
  return { leaderLinks, followerLinks, wire, linkSends, relays, roles };
}

describe("PrincipalSignalRelay leader", () => {
  it("forwards a frame for a claimed peer id with the link's username, not the frame's", () => {
    const { leaderLinks, followerLinks } = setupPair();
    followerLinks.claimSignalPeer("meet", ROOM, "meet-me");
    const got: Array<[string, string, RtcSignalEnvelope]> = [];
    followerLinks.subscribeSignal("meet", ROOM, (user, linkId, envelope) =>
      got.push([user, linkId, envelope]),
    );

    leaderLinks.receiveSignal("bob", "prin-bob", frame("offer"));

    expect(got).toEqual([["bob", "prin-bob", frame("offer")]]);
  });

  it("does not forward frames for a peer id no follower claimed", () => {
    const { leaderLinks, followerLinks, wire } = setupPair();
    followerLinks.claimSignalPeer("meet", ROOM, "meet-me");
    const got = vi.fn();
    followerLinks.subscribeSignal("meet", ROOM, got);

    leaderLinks.receiveSignal("bob", "prin-bob", frame("offer", { to: "meet-other" }));
    leaderLinks.receiveSignal("bob", "prin-bob", frame("offer", { room: "chat-2" }));

    expect(got).not.toHaveBeenCalled();
    expect(wire.filter((m) => m.type === "signal-in")).toEqual([]);
  });

  it("stops forwarding once the follower releases its peer id or closes", () => {
    const { leaderLinks, followerLinks, relays, wire } = setupPair();
    const release = followerLinks.claimSignalPeer("meet", ROOM, "meet-me");
    release();
    leaderLinks.receiveSignal("bob", "prin-bob", frame("offer"));
    expect(wire.filter((m) => m.type === "signal-in")).toEqual([]);

    followerLinks.claimSignalPeer("meet", ROOM, "meet-me");
    relays["tab-l"]!.dropTab("tab-f");
    leaderLinks.receiveSignal("bob", "prin-bob", frame("offer"));
    expect(wire.filter((m) => m.type === "signal-in")).toEqual([]);
  });

  it("sends a follower's frame on its own links to that user only", () => {
    const { followerLinks, linkSends } = setupPair();
    followerLinks.claimSignalPeer("meet", ROOM, "meet-me");
    const out = frame("offer", { from: "meet-me", to: "meet-bob" });

    expect(followerLinks.hasSignalLink("bob")).toBe(true);
    expect(followerLinks.sendSignal("bob", out)).toBe(1);

    expect(linkSends.get("prin-bob")).toEqual([out]);
    expect(linkSends.get("prin-eve")).toEqual([]);
  });

  it("refuses a follower frame whose sender is not a peer id that tab claimed", () => {
    const { followerLinks, linkSends } = setupPair();
    followerLinks.claimSignalPeer("meet", ROOM, "meet-me");

    followerLinks.sendSignal("bob", frame("offer", { from: "meet-someone", to: "meet-bob" }));

    expect(linkSends.get("prin-bob")).toEqual([]);
  });

  it("refuses a follower frame that fails the envelope rules", () => {
    const { followerLinks, linkSends } = setupPair();
    followerLinks.claimSignalPeer("meet", ROOM, "meet-me");
    const bye = { ...frame("offer", { from: "meet-me" }), type: "bye" } as unknown;

    followerLinks.sendSignal("bob", bye as RtcSignalEnvelope);

    expect(linkSends.get("prin-bob")).toEqual([]);
  });
});

describe("PrincipalSignalRelay follower", () => {
  it("drops a forwarded frame that arrives without a link username", () => {
    const { followerLinks, relays } = setupPair();
    followerLinks.claimSignalPeer("meet", ROOM, "meet-me");
    const got = vi.fn();
    followerLinks.subscribeSignal("meet", ROOM, got);

    relays["tab-f"]!.handle({
      type: "signal-in",
      fromTab: "tab-l",
      toTab: "tab-f",
      username: "",
      linkId: "prin-bob",
      envelope: frame("offer"),
    });
    relays["tab-f"]!.handle({
      type: "signal-in",
      fromTab: "tab-l",
      toTab: "tab-f",
      linkId: "prin-bob",
      envelope: frame("offer"),
    } as unknown as PrincipalSignalTabMessage);

    expect(got).not.toHaveBeenCalled();
  });

  it("uses HTTP for a user the leader holds no link to", () => {
    const { followerLinks, relays, wire } = setupPair();
    relays["tab-f"]!.onLeaderRoster(["eve"]);

    expect(followerLinks.hasSignalLink("bob")).toBe(false);
    expect(followerLinks.sendSignal("bob", frame("offer", { from: "meet-me" }))).toBe(0);
    expect(wire.filter((m) => m.type === "signal-out")).toEqual([]);
  });

  it("tells a new leader its peer ids on the leader's first roster", () => {
    const { followerLinks, relays, wire } = setupPair();
    followerLinks.claimSignalPeer("meet", ROOM, "meet-me");
    wire.length = 0;

    relays["tab-f"]!.onLeaderRoster(["bob"]);

    expect(wire).toEqual([
      {
        type: "signal-claims",
        fromTab: "tab-f",
        claims: [{ channel: "meet", room: ROOM, peerId: "meet-me" }],
      },
    ]);
  });

  it("a follower that becomes leader stops relaying and uses only its own links", () => {
    const { followerLinks, relays } = setupPair();
    relays["tab-f"]!.becomeLeader();

    expect(followerLinks.hasSignalLink("bob")).toBe(false);
    expect(followerLinks.sendSignal("bob", frame("offer", { from: "meet-me" }))).toBe(0);
  });
});

describe("Call in a follower window (PeerLinkSignal through the relay)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    applied.calls = [];
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  function followerCall(admit = (_id: string) => true) {
    const pair = setupPair();
    const roster: RtcPeerDescriptor[] = [{ id: "meet-bob", name: "Bob", user: "bob" }];
    const sendSignal = vi.fn(async () => undefined);
    const pc = {
      signalingState: "have-local-offer" as RTCSignalingState,
      localDescription: { type: "offer", sdp: "v=0 offer" } as RTCSessionDescriptionInit,
    };
    const host: PeerLinkSignalHost = {
      options: { channel: "meet", room: ROOM } as PeerLinkSignalHost["options"],
      scheduleTimeout: setTimeout,
      cancelTimeout: clearTimeout,
      getMyId: () => "meet-me",
      getRoomPeers: () => roster,
      peerConnection: () => pc as unknown as RTCPeerConnection,
      sendSignal,
      kickPoll: vi.fn(),
      log: () => undefined,
      exchange: () => ({}) as MeshSdpExchange,
      signalsEnabled: () => true,
    };
    const signal = new PeerLinkSignal(host, { links: pair.followerLinks, admit });
    signal.start();
    return { ...pair, signal, roster, sendSignal };
  }

  it("signals over the leader's link and applies the answer from it", async () => {
    const h = followerCall();

    expect(h.signal.carries("meet-bob")).toBe(true);
    expect(h.signal.trySend("meet-bob", "offer", { type: "offer", sdp: "v=0" })).toBe(true);
    expect(h.linkSends.get("prin-bob")).toHaveLength(1);

    h.leaderLinks.receiveSignal("bob", "prin-bob", frame("answer"));
    h.leaderLinks.receiveSignal("bob", "prin-bob", frame("ice"));
    await vi.advanceTimersByTimeAsync(PEER_LINK_ANSWER_WAIT_MS + 100);

    expect(applied.calls).toEqual(["answer:meet-bob", "ice:meet-bob"]);
    expect(h.sendSignal).not.toHaveBeenCalled();
  });

  it("runs the receiver checks against the relayed username", async () => {
    const h = followerCall();
    // The link belongs to eve; the frame claims bob's peer id.
    h.leaderLinks.receiveSignal("eve", "prin-eve", frame("offer"));
    await vi.advanceTimersByTimeAsync(0);
    expect(applied.calls).toEqual([]);

    const knocking = followerCall((id) => id !== "meet-bob");
    knocking.leaderLinks.receiveSignal("bob", "prin-bob", frame("offer"));
    await vi.advanceTimersByTimeAsync(0);
    expect(applied.calls).toEqual([]);
  });

  it("falls back to PHP when the leader never replies within the answer wait", async () => {
    const h = followerCall();
    // The leader is gone: nothing listens on the tab channel any more.
    h.roles["tab-l"] = "follower";

    expect(h.signal.trySend("meet-bob", "offer", { type: "offer", sdp: "v=0" })).toBe(true);
    await vi.advanceTimersByTimeAsync(PEER_LINK_ANSWER_WAIT_MS);

    // Exactly the offer sent over the link (it may carry the relay slot's stream name),
    // not the connection's own local description.
    expect(h.sendSignal).toHaveBeenCalledWith("meet-bob", "offer", {
      type: "offer",
      sdp: "v=0",
    });
    expect(h.signal.carries("meet-bob")).toBe(false);
  });

  it("releases its claim when the call stops", () => {
    const h = followerCall();
    expect(h.followerLinks.signalPeerClaims()).toHaveLength(1);
    h.signal.stop();
    expect(h.followerLinks.signalPeerClaims()).toEqual([]);
  });
});

class MockBroadcastChannel {
  static peers: MockBroadcastChannel[] = [];

  onmessage: ((event: MessageEvent) => void) | null = null;

  constructor(_name: string) {
    MockBroadcastChannel.peers.push(this);
  }

  postMessage(data: unknown): void {
    const copy = structuredClone(data);
    for (const peer of MockBroadcastChannel.peers) {
      if (peer !== this) peer.onmessage?.({ data: copy } as MessageEvent);
    }
  }

  close(): void {
    const index = MockBroadcastChannel.peers.indexOf(this);
    if (index >= 0) MockBroadcastChannel.peers.splice(index, 1);
  }
}

class LinkedSession implements PresenceMeshSession {
  peers: RtcPeerDescriptor[] = [{ id: "prin-bob", name: "Bob", user: "bob" }];

  private readonly listeners = new Set<(event: PresenceMeshEvent) => void>();

  async join(): Promise<{ peerId: string }> {
    return { peerId: "prin-me" };
  }

  async leave(): Promise<void> {}

  broadcast(): void {}

  sendTo(): void {}

  getRoomPeers(): RtcPeerDescriptor[] {
    return this.peers;
  }

  isLinked(peerId: string): boolean {
    return peerId === "prin-bob";
  }

  onEvent(listener: (event: PresenceMeshEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
}

describe("PresenceStore wires the relay to the tab channel", () => {
  beforeEach(() => {
    MockBroadcastChannel.peers = [];
    Reflect.deleteProperty(globalThis, "BroadcastChannel");
    vi.stubGlobal("BroadcastChannel", MockBroadcastChannel);
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    MockBroadcastChannel.peers = [];
  });

  it("a call in the follower window reaches the leader's link both ways, and falls back after handoff", async () => {
    const leaderLinks = new PrincipalLinkRegistry();
    const followerLinks = new PrincipalLinkRegistry();
    const bobSends: unknown[] = [];
    leaderLinks.registerLink({
      username: "bob",
      principalPeerId: "prin-bob",
      send: (payload) => bobSends.push(payload),
    });
    const self = { username: "alice", displayName: "Alice" };
    const leader = createPresenceStore({
      createSession: () => new LinkedSession(),
      joinMode: "eager",
      visibility: null,
      crossWindowLeader: true,
      linkRegistry: leaderLinks,
      createTabCoordinator: (handlers) => new PrincipalTabCoordinator(handlers, "tab-a"),
    });
    const follower = createPresenceStore({
      createSession: () => new LinkedSession(),
      joinMode: "eager",
      visibility: null,
      crossWindowLeader: true,
      linkRegistry: followerLinks,
      createTabCoordinator: (handlers) => new PrincipalTabCoordinator(handlers, "tab-b"),
    });
    leader.start(self);
    follower.start(self);
    await vi.advanceTimersByTimeAsync(PRINCIPAL_ELECTION_GRACE_MS);
    await Promise.resolve();
    expect(leader.meshLeader).toBe(true);
    expect(follower.meshLeader).toBe(false);

    followerLinks.claimSignalPeer("meet", ROOM, "meet-me");
    const got: Array<[string, string]> = [];
    followerLinks.subscribeSignal("meet", ROOM, (user, linkId) => got.push([user, linkId]));

    expect(followerLinks.hasSignalLink("bob")).toBe(true);
    const out = frame("offer", { from: "meet-me", to: "meet-bob" });
    expect(followerLinks.sendSignal("bob", out)).toBe(1);
    expect(bobSends).toEqual([out]);

    leaderLinks.receiveSignal("bob", "prin-bob", frame("answer"));
    expect(got).toEqual([["bob", "prin-bob"]]);

    // Leader window closes: the follower stops relaying until its own links open.
    await leader.stop();
    await vi.advanceTimersByTimeAsync(PRINCIPAL_ELECTION_GRACE_MS + 2_000);
    expect(follower.meshLeader).toBe(true);
    expect(followerLinks.hasSignalLink("bob")).toBe(false);
    expect(followerLinks.sendSignal("bob", out)).toBe(0);

    await follower.stop();
  });
});
