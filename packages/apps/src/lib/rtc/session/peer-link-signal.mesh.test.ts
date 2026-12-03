import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PEER_LINK_ANSWER_WAIT_MS } from "@/lib/rtc/session/peer-link-signal";
import { RtcPeerMesh } from "@/lib/rtc/session/peer-mesh";
import { PrincipalLinkRegistry } from "@/lib/rtc/session/principal-link-registry";
import { parseRtcSignalEnvelope } from "@/lib/rtc/session/peer-link-signal-envelope";
import type { HttpSignalingClient } from "@/lib/rtc/signaling/http-client";
import type { RtcPeerDescriptor, RtcSettings } from "@/lib/rtc/types";

vi.mock("@/lib/rtc/log", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/rtc/log")>();
  return { ...actual, rtcLog: vi.fn() };
});
vi.mock("@/lib/rtc/telemetry/selected-pair", () => ({ logSelectedPairTelemetry: vi.fn() }));

const RTC_SETTINGS: RtcSettings = { stunUrls: "", turnAvailable: false, forceRelay: false };

type StubPc = {
  signalingState: RTCSignalingState;
  localDescription: RTCSessionDescriptionInit | null;
  remoteDescription: RTCSessionDescriptionInit | null;
  [key: string]: unknown;
};

function stubPc(label: string): RTCPeerConnection {
  const pc: StubPc = {
    connectionState: "new",
    iceConnectionState: "new",
    signalingState: "stable",
    localDescription: null,
    remoteDescription: null,
    getSenders: () => [],
    getTransceivers: () => [],
    close: vi.fn(),
    addTrack: vi.fn(),
    createOffer: vi.fn(async () => ({ type: "offer", sdp: `v=0 offer ${label}\r\n` })),
    createAnswer: vi.fn(async () => ({ type: "answer", sdp: `v=0 answer ${label}\r\n` })),
    setLocalDescription: vi.fn(async (desc: RTCSessionDescriptionInit) => {
      pc.localDescription = desc;
      if (desc.type === "offer") pc.signalingState = "have-local-offer";
      if (desc.type === "answer") pc.signalingState = "stable";
    }),
    setRemoteDescription: vi.fn(async (desc: RTCSessionDescriptionInit) => {
      pc.remoteDescription = desc;
      if (desc.type === "offer") pc.signalingState = "have-remote-offer";
      if (desc.type === "answer") pc.signalingState = "stable";
    }),
    addIceCandidate: vi.fn(async () => undefined),
    createDataChannel: vi.fn(() => ({ readyState: "connecting", close: vi.fn(), send: vi.fn() })),
  };
  return pc as unknown as RTCPeerConnection;
}

function signaling(peerId: string, peers: RtcPeerDescriptor[]) {
  const sends: Array<{ to: string; type: string }> = [];
  const client = {
    join: vi.fn(async () => ({ peerId, peers, sessionKey: null })),
    poll: vi.fn(async () => ({ peers, messages: [] })),
    send: vi.fn(async (input: { to: string; type: string }) => {
      sends.push({ to: input.to, type: input.type });
      return { ok: true };
    }),
    leave: vi.fn(async () => ({ ok: true })),
  };
  return { client: client as unknown as HttpSignalingClient, sends };
}

/** Two tabs, each with its own presence link registry, linked to each other. */
function linkedPair(options: { dropFramesToBob?: boolean } = {}) {
  const aliceLinks = new PrincipalLinkRegistry();
  const bobLinks = new PrincipalLinkRegistry();
  // The wire: frames are serialized like on a data channel.
  const wire = (payload: unknown) => parseRtcSignalEnvelope(JSON.stringify(payload));
  aliceLinks.registerLink({
    username: "bob",
    principalPeerId: "prin-bob",
    send: (payload) => {
      const envelope = wire(payload);
      if (envelope && !options.dropFramesToBob)
        bobLinks.receiveSignal("alice", "prin-alice", envelope);
    },
  });
  bobLinks.registerLink({
    username: "alice",
    principalPeerId: "prin-alice",
    send: (payload) => {
      const envelope = wire(payload);
      if (envelope) aliceLinks.receiveSignal("bob", "prin-bob", envelope);
    },
  });
  const alice = signaling("a", [{ id: "b", name: "Bob", user: "bob" }]);
  const bob = signaling("b", [{ id: "a", name: "Alice", user: "alice" }]);
  const pcs: RTCPeerConnection[] = [];
  const mesh = (id: string, http: HttpSignalingClient, links: PrincipalLinkRegistry) =>
    new RtcPeerMesh({
      channel: "meet",
      room: "chat-1",
      signaling: http,
      rtcSettings: RTC_SETTINGS,
      initiatorRule: "lowerId",
      pollIntervals: { connectingMs: 400, steadyMs: 1200 },
      peerLinks: { admit: () => true, links },
      ports: {
        createPeerConnection: () => {
          const pc = stubPc(id);
          pcs.push(pc);
          return pc;
        },
      },
    });
  return {
    alice,
    bob,
    aliceMesh: mesh("a", alice.client, aliceLinks),
    bobMesh: mesh("b", bob.client, bobLinks),
  };
}

async function flush(): Promise<void> {
  for (let i = 0; i < 20; i += 1) await Promise.resolve();
}

describe("RtcPeerMesh with peer links", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("dials over the presence link with no offer or answer sent to PHP", async () => {
    const pair = linkedPair();
    await pair.bobMesh.join({ name: "Bob" });
    await pair.aliceMesh.join({ name: "Alice" });
    await vi.advanceTimersByTimeAsync(0);
    await flush();

    const alicePc = pair.aliceMesh.getPeerConnection("b");
    const bobPc = pair.bobMesh.getPeerConnection("a");
    expect(alicePc?.remoteDescription?.sdp).toBe("v=0 answer b\r\n");
    expect(bobPc?.remoteDescription?.sdp).toBe("v=0 offer a\r\n");
    const signals = [...pair.alice.sends, ...pair.bob.sends].filter((send) =>
      ["offer", "answer", "ice"].includes(send.type),
    );
    expect(signals).toEqual([]);

    // No answer wait fires later.
    await vi.advanceTimersByTimeAsync(PEER_LINK_ANSWER_WAIT_MS * 2);
    expect(pair.alice.sends.filter((send) => send.type === "offer")).toEqual([]);
    await pair.aliceMesh.leave();
    await pair.bobMesh.leave();
  });

  it("falls back to PHP when the link drops the offer", async () => {
    const pair = linkedPair({ dropFramesToBob: true });
    await pair.aliceMesh.join({ name: "Alice" });
    await vi.advanceTimersByTimeAsync(0);
    await flush();
    expect(pair.alice.sends).toEqual([]);

    await vi.advanceTimersByTimeAsync(PEER_LINK_ANSWER_WAIT_MS);
    await flush();
    expect(pair.alice.sends).toEqual([{ to: "b", type: "offer" }]);
    await pair.aliceMesh.leave();
  });

  it("keeps the roster pull asked for during an in-flight poll", async () => {
    // Bob ("b") is not on Alice's roster yet; Alice ("a") is on Bob's, and "a" dials "b".
    const aliceLinks = new PrincipalLinkRegistry();
    const bobLinks = new PrincipalLinkRegistry();
    bobLinks.registerLink({
      username: "alice",
      principalPeerId: "prin-alice",
      send: (payload) => {
        const envelope = parseRtcSignalEnvelope(JSON.stringify(payload));
        if (envelope) aliceLinks.receiveSignal("bob", "prin-bob", envelope);
      },
    });
    aliceLinks.registerLink({ username: "bob", principalPeerId: "prin-bob", send: () => {} });
    let releasePoll: (value: { peers: RtcPeerDescriptor[]; messages: [] }) => void = () => {};
    const bob = signaling("a", []);
    const alice = signaling("b", []);
    const alicePoll = vi.mocked(alice.client.poll);
    alicePoll.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          releasePoll = resolve;
        }),
    );
    const mesh = (http: HttpSignalingClient, links: PrincipalLinkRegistry) =>
      new RtcPeerMesh({
        channel: "meet",
        room: "chat-1",
        signaling: http,
        rtcSettings: RTC_SETTINGS,
        initiatorRule: "lowerId",
        pollIntervals: { connectingMs: 400, steadyMs: 5000 },
        peerLinks: { admit: () => true, links },
        ports: { createPeerConnection: () => stubPc("x") },
      });
    const aliceMesh = mesh(alice.client, aliceLinks);
    await aliceMesh.join({ name: "Alice" });
    await vi.advanceTimersByTimeAsync(400);
    expect(alicePoll).toHaveBeenCalledTimes(1);

    vi.mocked(bob.client.join).mockResolvedValueOnce({
      peerId: "a",
      peers: [{ id: "b", name: "Alice", user: "alice" }],
      sessionKey: null,
    } as never);
    const bobMesh = mesh(bob.client, bobLinks);
    await bobMesh.join({ name: "Bob" });
    await vi.advanceTimersByTimeAsync(0);
    await flush();
    // The offer waits for Alice's roster; her poll is still in flight.
    releasePoll({ peers: [], messages: [] });
    await vi.advanceTimersByTimeAsync(450);
    expect(alicePoll).toHaveBeenCalledTimes(2);
    await aliceMesh.leave();
    await bobMesh.leave();
  });

  it("sends bye over PHP", async () => {
    const pair = linkedPair();
    await pair.bobMesh.join({ name: "Bob" });
    await pair.aliceMesh.join({ name: "Alice" });
    await vi.advanceTimersByTimeAsync(0);
    await flush();
    await pair.aliceMesh.sendByeToAll();
    expect(pair.alice.sends).toEqual([{ to: "b", type: "bye" }]);
    await pair.aliceMesh.leave();
    await pair.bobMesh.leave();
  });
});
