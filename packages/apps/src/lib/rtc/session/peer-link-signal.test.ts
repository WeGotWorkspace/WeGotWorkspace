import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RELAY_ASK_MS, RELAY_ASK_PHP_MS } from "@/lib/rtc/session/ice-recovery";
import type { RtcSignalEnvelope } from "@/lib/rtc/session/peer-link-signal-envelope";
import {
  PEER_LINK_ANSWER_WAIT_MS,
  PEER_LINK_ROSTER_WAIT_MS,
  PeerLinkSignal,
  type PeerLinkSignalHost,
} from "@/lib/rtc/session/peer-link-signal";
import type { MeshSdpExchange } from "@/lib/rtc/session/mesh-sdp-exchange";
import { PrincipalLinkRegistry } from "@/lib/rtc/session/principal-link-registry";
import type { RtcPeerDescriptor } from "@/lib/rtc/types";

const applied = vi.hoisted(() => ({
  calls: [] as string[],
  offerDelayMs: 0,
}));

vi.mock("@/lib/rtc/session/mesh-sdp-exchange", () => ({
  acceptMeshOffer: vi.fn(async (_exchange: unknown, from: string) => {
    if (applied.offerDelayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, applied.offerDelayMs));
    }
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

type Harness = {
  signal: PeerLinkSignal;
  registry: PrincipalLinkRegistry;
  roster: RtcPeerDescriptor[];
  linkSends: Map<string, unknown[]>;
  sendSignal: ReturnType<typeof vi.fn>;
  kickPoll: ReturnType<typeof vi.fn>;
  pc: { signalingState: RTCSignalingState; localDescription: RTCSessionDescriptionInit | null };
  admitted: Set<string>;
  state: { signalsEnabled: boolean };
};

function setup(options: { links?: Record<string, string> } = {}): Harness {
  const registry = new PrincipalLinkRegistry();
  const linkSends = new Map<string, unknown[]>();
  // principal peer id → username
  const links = options.links ?? { "prin-bob": "bob" };
  for (const [principalPeerId, username] of Object.entries(links)) {
    linkSends.set(principalPeerId, []);
    registry.registerLink({
      username,
      principalPeerId,
      send: (payload) => linkSends.get(principalPeerId)?.push(payload),
    });
  }
  const roster: RtcPeerDescriptor[] = [];
  const sendSignal = vi.fn(async () => undefined);
  const kickPoll = vi.fn();
  const pc = {
    signalingState: "have-local-offer" as RTCSignalingState,
    localDescription: { type: "offer", sdp: "v=0 offer" } as RTCSessionDescriptionInit | null,
  };
  const admitted = new Set<string>(["meet-bob", "meet-bob2", "meet-carol", "meet-x", "meet-y"]);
  const state = { signalsEnabled: true };
  const host: PeerLinkSignalHost = {
    options: { channel: "meet", room: ROOM } as PeerLinkSignalHost["options"],
    scheduleTimeout: setTimeout,
    cancelTimeout: clearTimeout,
    getMyId: () => "meet-me",
    getRoomPeers: () => roster,
    peerConnection: () => pc as unknown as RTCPeerConnection,
    sendSignal,
    kickPoll,
    log: () => undefined,
    exchange: () => ({}) as MeshSdpExchange,
    signalsEnabled: () => state.signalsEnabled,
    now: () => Date.now(),
  };
  const signal = new PeerLinkSignal(host, {
    links: registry,
    admit: (peerId) => admitted.has(peerId),
  });
  signal.start();
  return { signal, registry, roster, linkSends, sendSignal, kickPoll, pc, admitted, state };
}

function frame(
  type: RtcSignalEnvelope["type"],
  from = "meet-bob",
  extra: Partial<RtcSignalEnvelope> = {},
): RtcSignalEnvelope {
  return {
    v: 1,
    kind: "rtc-signal",
    channel: "meet",
    room: ROOM,
    from,
    to: "meet-me",
    type,
    payload: type === "ice" ? { candidates: [] } : { type, sdp: `v=0 ${type}` },
    ...extra,
  };
}

async function settle(): Promise<void> {
  await vi.advanceTimersByTimeAsync(0);
}

describe("PeerLinkSignal send", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    applied.calls = [];
    applied.offerDelayMs = 0;
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("sends offer, answer and ice over every link of the receiver's user", () => {
    const h = setup({ links: { "prin-bob": "bob", "prin-bob-tab2": "bob", "prin-eve": "eve" } });
    h.roster.push({ id: "meet-bob", name: "Bob", user: "bob" });

    expect(h.signal.trySend("meet-bob", "offer", { type: "offer", sdp: "v=0" })).toBe(true);
    expect(h.signal.trySend("meet-bob", "ice", { candidates: [{ candidate: "c" }] })).toBe(true);

    expect(h.linkSends.get("prin-bob")).toHaveLength(2);
    expect(h.linkSends.get("prin-bob-tab2")).toHaveLength(2);
    expect(h.linkSends.get("prin-eve")).toHaveLength(0);
    expect(h.linkSends.get("prin-bob")?.[0]).toEqual({
      v: 1,
      kind: "rtc-signal",
      channel: "meet",
      room: ROOM,
      from: "meet-me",
      to: "meet-bob",
      type: "offer",
      payload: { type: "offer", sdp: "v=0" },
    });
  });

  it("leaves pairs without a link on PHP: guests, other Teams, no open link", () => {
    const h = setup();
    h.roster.push(
      { id: "meet-guest", name: "Guest" },
      { id: "meet-carol", name: "Carol", user: "carol" },
    );

    expect(h.signal.trySend("meet-guest", "offer", { type: "offer", sdp: "v=0" })).toBe(false);
    expect(h.signal.trySend("meet-carol", "offer", { type: "offer", sdp: "v=0" })).toBe(false);
    expect(h.signal.trySend("meet-unknown", "offer", { type: "offer", sdp: "v=0" })).toBe(false);
    expect(h.signal.carries("meet-guest")).toBe(false);
    expect(h.signal.carries("meet-carol")).toBe(false);
  });

  it("keeps bye, chat, control and mailbox sends on PHP", () => {
    const h = setup();
    h.roster.push({ id: "meet-bob", name: "Bob", user: "bob" });
    for (const type of ["bye", "chat", "control", "yjs", "yjs-sv"]) {
      expect(h.signal.trySend("meet-bob", type, {})).toBe(false);
    }
    expect(h.linkSends.get("prin-bob")).toHaveLength(0);
  });

  it("sends a frame over 32 KB over PHP", () => {
    const h = setup();
    h.roster.push({ id: "meet-bob", name: "Bob", user: "bob" });
    const sdp = "x".repeat(33 * 1024);
    expect(h.signal.trySend("meet-bob", "offer", { type: "offer", sdp })).toBe(false);
  });

  it("counts a pair carried over a link as linked until it moves to PHP", () => {
    const h = setup();
    h.roster.push({ id: "meet-bob", name: "Bob", user: "bob" });
    expect(h.signal.carries("meet-bob")).toBe(true);
    h.signal.noteHttpOffer("meet-bob");
    expect(h.signal.carries("meet-bob")).toBe(false);
  });

  it("resends the offer and its ICE over PHP when no answer arrives", async () => {
    const h = setup();
    h.roster.push({ id: "meet-bob", name: "Bob", user: "bob" });
    h.signal.trySend("meet-bob", "offer", { type: "offer", sdp: "v=0 offer" });
    h.signal.trySend("meet-bob", "ice", { candidates: [{ candidate: "c1" }] });
    h.signal.trySend("meet-bob", "ice", { candidates: [{ candidate: "c2" }] });

    await vi.advanceTimersByTimeAsync(PEER_LINK_ANSWER_WAIT_MS - 1);
    expect(h.sendSignal).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);

    expect(h.sendSignal.mock.calls).toEqual([
      ["meet-bob", "offer", { type: "offer", sdp: "v=0 offer" }],
      ["meet-bob", "ice", { candidates: [{ candidate: "c1" }] }],
      ["meet-bob", "ice", { candidates: [{ candidate: "c2" }] }],
    ]);
    // The pair stays on PHP for the rest of the call.
    expect(h.signal.trySend("meet-bob", "ice", { candidates: [] })).toBe(false);
    expect(h.signal.carries("meet-bob")).toBe(false);
  });

  it("resends the offer payload it sent, not the local description", async () => {
    const h = setup();
    h.roster.push({ id: "meet-bob", name: "Bob", user: "bob" });
    (h.pc as { localDescription?: unknown }).localDescription = { type: "offer", sdp: "plain" };
    h.signal.trySend("meet-bob", "offer", { type: "offer", sdp: "a=msid:wgw-relay" });
    await vi.advanceTimersByTimeAsync(PEER_LINK_ANSWER_WAIT_MS);
    expect(h.sendSignal.mock.calls[0]).toEqual([
      "meet-bob",
      "offer",
      { type: "offer", sdp: "a=msid:wgw-relay" },
    ]);
  });

  it("does not fall back once the answer arrived over the link", async () => {
    const h = setup();
    h.roster.push({ id: "meet-bob", name: "Bob", user: "bob" });
    h.signal.trySend("meet-bob", "offer", { type: "offer", sdp: "v=0 offer" });
    h.registry.receiveSignal("bob", "prin-bob", frame("answer"));
    await settle();
    await vi.advanceTimersByTimeAsync(PEER_LINK_ANSWER_WAIT_MS * 2);

    expect(applied.calls).toEqual(["answer:meet-bob"]);
    expect(h.sendSignal).not.toHaveBeenCalled();
    expect(h.signal.carries("meet-bob")).toBe(true);
  });

  it("does not resend when the answer came over PHP instead", async () => {
    const h = setup();
    h.roster.push({ id: "meet-bob", name: "Bob", user: "bob" });
    h.signal.trySend("meet-bob", "offer", { type: "offer", sdp: "v=0 offer" });
    h.pc.signalingState = "stable";
    await vi.advanceTimersByTimeAsync(PEER_LINK_ANSWER_WAIT_MS);
    expect(h.sendSignal).not.toHaveBeenCalled();
  });

  it("moves a pair to PHP when its offer arrives over PHP", async () => {
    const h = setup();
    h.roster.push({ id: "meet-bob", name: "Bob", user: "bob" });
    h.signal.trySend("meet-bob", "offer", { type: "offer", sdp: "v=0 offer" });
    h.signal.noteHttpOffer("meet-bob");

    expect(h.signal.trySend("meet-bob", "answer", { type: "answer", sdp: "v=0" })).toBe(false);
    // The answer wait is cancelled: no resend.
    await vi.advanceTimersByTimeAsync(PEER_LINK_ANSWER_WAIT_MS);
    expect(h.sendSignal).not.toHaveBeenCalled();
  });

  it("gives a pair on a presence link the 2 s relay wait", async () => {
    const h = setup();
    h.roster.push({ id: "meet-bob", name: "Bob", user: "bob" });
    expect(h.signal.relayWaitMs("meet-bob")).toBe(RELAY_ASK_MS);
    h.signal.trySend("meet-bob", "offer", { type: "offer", sdp: "v=0 offer" });
    h.registry.receiveSignal("bob", "prin-bob", frame("answer"));
    await settle();
    expect(h.signal.relayWaitMs("meet-bob")).toBe(RELAY_ASK_MS);
  });

  it("gives pairs that signal over PHP the 5 s relay wait: guests, other Teams, fallback", async () => {
    const h = setup();
    h.roster.push(
      { id: "meet-guest", name: "Guest" },
      { id: "meet-carol", name: "Carol", user: "carol" },
      { id: "meet-bob", name: "Bob", user: "bob" },
    );
    expect(h.signal.relayWaitMs("meet-guest")).toBe(RELAY_ASK_PHP_MS);
    expect(h.signal.relayWaitMs("meet-carol")).toBe(RELAY_ASK_PHP_MS);

    h.signal.trySend("meet-bob", "offer", { type: "offer", sdp: "v=0 offer" });
    // No answer yet: room for the answer wait plus the PHP wait, in case it falls back.
    expect(h.signal.relayWaitMs("meet-bob")).toBe(PEER_LINK_ANSWER_WAIT_MS + RELAY_ASK_PHP_MS);
    await vi.advanceTimersByTimeAsync(PEER_LINK_ANSWER_WAIT_MS);
    expect(h.signal.relayWaitMs("meet-bob")).toBe(RELAY_ASK_PHP_MS);
  });

  it("gives a pair whose offer arrived over PHP the 5 s relay wait", () => {
    const h = setup();
    h.roster.push({ id: "meet-bob", name: "Bob", user: "bob" });
    h.signal.noteHttpOffer("meet-bob");
    expect(h.signal.relayWaitMs("meet-bob")).toBe(RELAY_ASK_PHP_MS);
  });

  it("forgets a pair's PHP state when the peer leaves the roster", () => {
    const h = setup();
    h.roster.push({ id: "meet-bob", name: "Bob", user: "bob" });
    h.signal.noteHttpOffer("meet-bob");
    h.roster.length = 0;
    h.signal.onRoster();
    h.roster.push({ id: "meet-bob", name: "Bob", user: "bob" });
    expect(h.signal.carries("meet-bob")).toBe(true);
  });
});

describe("PeerLinkSignal receive", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    applied.calls = [];
    applied.offerDelayMs = 0;
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("applies a frame from a roster peer of the link's user", async () => {
    const h = setup();
    h.roster.push({ id: "meet-bob", name: "Bob", user: "bob" });
    h.registry.receiveSignal("bob", "prin-bob", frame("offer"));
    await settle();
    expect(applied.calls).toEqual(["offer:meet-bob"]);
  });

  it("drops an offer whose fingerprint differs from the sender's roster fp (#2546)", async () => {
    const h = setup();
    const hex = (byte: string) => Array.from({ length: 32 }, () => byte).join(":");
    h.roster.push({ id: "meet-bob", name: "Bob", user: "bob", fp: `sha-256 ${hex("AA")}` });
    const sdp = (byte: string) => ({
      type: "offer",
      sdp: `v=0\r\na=fingerprint:sha-256 ${hex(byte)}\r\n`,
    });
    h.registry.receiveSignal("bob", "prin-bob", frame("offer", "meet-bob", { payload: sdp("BB") }));
    await settle();
    expect(applied.calls).toEqual([]);
    h.registry.receiveSignal("bob", "prin-bob", frame("offer", "meet-bob", { payload: sdp("AA") }));
    h.registry.receiveSignal("bob", "prin-bob", frame("ice"));
    await settle();
    expect(applied.calls).toEqual(["offer:meet-bob", "ice:meet-bob"]);
  });

  it("ignores a frame for another room or another tab's peer id", async () => {
    const h = setup();
    h.roster.push({ id: "meet-bob", name: "Bob", user: "bob" });
    h.registry.receiveSignal("bob", "prin-bob", frame("offer", "meet-bob", { to: "meet-tab2" }));
    h.registry.receiveSignal("bob", "prin-bob", frame("offer", "meet-bob", { room: "chat-2" }));
    h.registry.receiveSignal("bob", "prin-bob", frame("offer", "meet-bob", { channel: "collab" }));
    await settle();
    expect(applied.calls).toEqual([]);
  });

  it("drops a frame whose sender is not on the Meet roster", async () => {
    const h = setup();
    h.registry.receiveSignal("bob", "prin-bob", frame("offer", "meet-x"));
    await settle();
    expect(applied.calls).toEqual([]);

    await vi.advanceTimersByTimeAsync(PEER_LINK_ROSTER_WAIT_MS);
    // Joining the roster after the wait no longer applies the dropped frame.
    h.roster.push({ id: "meet-x", name: "X", user: "bob" });
    h.signal.onRoster();
    await settle();
    expect(applied.calls).toEqual([]);
  });

  it("applies a waiting frame once the roster poll lists its sender", async () => {
    const h = setup();
    h.registry.receiveSignal("bob", "prin-bob", frame("offer", "meet-bob2"));
    h.registry.receiveSignal("bob", "prin-bob", frame("ice", "meet-bob2"));
    await settle();
    expect(applied.calls).toEqual([]);

    h.roster.push({ id: "meet-bob2", name: "Bob", user: "bob" });
    h.signal.onRoster();
    await settle();
    expect(applied.calls).toEqual(["offer:meet-bob2", "ice:meet-bob2"]);
  });

  it("drops a frame whose roster user differs from the link user", async () => {
    const h = setup({ links: { "prin-bob": "bob", "prin-mallory": "mallory" } });
    h.roster.push({ id: "meet-bob", name: "Bob", user: "bob" });
    // Mallory's link claims Bob's Meet peer id.
    h.registry.receiveSignal("mallory", "prin-mallory", frame("offer", "meet-bob"));
    await settle();
    expect(applied.calls).toEqual([]);
  });

  it("drops every waiting frame of a sender when a second link claims it", async () => {
    const h = setup({ links: { "prin-bob": "bob", "prin-mallory": "mallory" } });
    h.registry.receiveSignal("bob", "prin-bob", frame("offer", "meet-bob2"));
    h.registry.receiveSignal("mallory", "prin-mallory", frame("ice", "meet-bob2"));
    h.roster.push({ id: "meet-bob2", name: "Bob", user: "bob" });
    h.signal.onRoster();
    await settle();
    expect(applied.calls).toEqual([]);
  });

  it("drops a waiting frame when the roster lists the sender under another user", async () => {
    const h = setup();
    h.registry.receiveSignal("bob", "prin-bob", frame("offer", "meet-x"));
    h.roster.push({ id: "meet-x", name: "Carol", user: "carol" });
    h.signal.onRoster();
    await settle();
    expect(applied.calls).toEqual([]);
  });

  it("drops a frame from a guest roster row (no user)", async () => {
    const h = setup();
    h.roster.push({ id: "meet-bob", name: "Guest" });
    h.registry.receiveSignal("bob", "prin-bob", frame("offer"));
    await settle();
    expect(applied.calls).toEqual([]);
  });

  it("drops frames from a peer the app does not admit (knocker)", async () => {
    const h = setup();
    h.roster.push({ id: "meet-bob", name: "Bob", user: "bob" });
    h.admitted.delete("meet-bob");
    h.registry.receiveSignal("bob", "prin-bob", frame("offer"));
    await settle();
    expect(applied.calls).toEqual([]);
  });

  it("drops frames while this tab is not admitted itself", async () => {
    const h = setup();
    h.roster.push({ id: "meet-bob", name: "Bob", user: "bob" });
    h.state.signalsEnabled = false;
    h.registry.receiveSignal("bob", "prin-bob", frame("offer"));
    await settle();
    expect(applied.calls).toEqual([]);
  });

  it("applies frames from one sender in order", async () => {
    const h = setup();
    h.roster.push({ id: "meet-bob", name: "Bob", user: "bob" });
    applied.offerDelayMs = 50;
    h.registry.receiveSignal("bob", "prin-bob", frame("offer"));
    h.registry.receiveSignal("bob", "prin-bob", frame("ice"));
    h.registry.receiveSignal("bob", "prin-bob", frame("ice"));
    await vi.advanceTimersByTimeAsync(100);
    expect(applied.calls).toEqual(["offer:meet-bob", "ice:meet-bob", "ice:meet-bob"]);
  });

  it("waits for at most 2 unknown senders and 16 frames per link", async () => {
    const h = setup({ links: { "prin-bob": "bob", "prin-bob-2": "bob" } });
    h.registry.receiveSignal("bob", "prin-bob", frame("offer", "meet-x"));
    h.registry.receiveSignal("bob", "prin-bob", frame("offer", "meet-y"));
    // A third unknown sender on the same link is dropped.
    h.registry.receiveSignal("bob", "prin-bob", frame("offer", "meet-z"));
    for (let i = 0; i < 20; i += 1)
      h.registry.receiveSignal("bob", "prin-bob", frame("ice", "meet-x"));
    // Another link has its own bounds.
    h.registry.receiveSignal("bob", "prin-bob-2", frame("offer", "meet-bob2"));

    h.roster.push(
      { id: "meet-x", name: "X", user: "bob" },
      { id: "meet-y", name: "Y", user: "bob" },
      { id: "meet-z", name: "Z", user: "bob" },
      { id: "meet-bob2", name: "Bob", user: "bob" },
    );
    h.admitted.add("meet-z");
    h.signal.onRoster();
    await settle();

    expect(applied.calls.filter((call) => call === "offer:meet-z")).toEqual([]);
    expect(
      applied.calls.filter((call) => call.endsWith(":meet-x") || call.endsWith(":meet-y")),
    ).toHaveLength(16);
    expect(applied.calls).toContain("offer:meet-bob2");
  });

  it("caps waiting frames per link, also for a sender first queued on another link", async () => {
    const h = setup({ links: { "prin-bob": "bob", "prin-bob-2": "bob" } });
    h.registry.receiveSignal("bob", "prin-bob", frame("offer", "meet-x"));
    for (let i = 0; i < 17; i += 1)
      h.registry.receiveSignal("bob", "prin-bob-2", frame("ice", "meet-x"));
    h.roster.push({ id: "meet-x", name: "X", user: "bob" });
    h.signal.onRoster();
    await settle();
    // 1 offer from link one, 16 of the 17 ice frames from link two.
    expect(applied.calls).toHaveLength(17);
  });

  it("pulls a poll forward once per poll cycle and never faster than once a second", async () => {
    const h = setup();
    h.registry.receiveSignal("bob", "prin-bob", frame("offer", "meet-x"));
    h.registry.receiveSignal("bob", "prin-bob", frame("ice", "meet-x"));
    expect(h.kickPoll).toHaveBeenCalledTimes(1);

    // A poll came back without the sender, but within a second of the kick.
    h.signal.onPollCycle();
    await vi.advanceTimersByTimeAsync(500);
    h.registry.receiveSignal("bob", "prin-bob", frame("ice", "meet-x"));
    expect(h.kickPoll).toHaveBeenCalledTimes(1);

    // Past a second since the kick, after a poll cycle: one more kick.
    await vi.advanceTimersByTimeAsync(600);
    h.registry.receiveSignal("bob", "prin-bob", frame("ice", "meet-x"));
    expect(h.kickPoll).toHaveBeenCalledTimes(2);
    h.registry.receiveSignal("bob", "prin-bob", frame("ice", "meet-x"));
    await vi.advanceTimersByTimeAsync(2_000);
    h.registry.receiveSignal("bob", "prin-bob", frame("ice", "meet-x"));
    expect(h.kickPoll).toHaveBeenCalledTimes(2);

    // Waiting adds no polls of its own: timers alone never kick.
    h.signal.onPollCycle();
    await vi.advanceTimersByTimeAsync(PEER_LINK_ROSTER_WAIT_MS);
    expect(h.kickPoll).toHaveBeenCalledTimes(2);
  });

  it("stops receiving after stop", async () => {
    const h = setup();
    h.roster.push({ id: "meet-bob", name: "Bob", user: "bob" });
    h.signal.stop();
    h.registry.receiveSignal("bob", "prin-bob", frame("offer"));
    await settle();
    expect(applied.calls).toEqual([]);
  });
});
