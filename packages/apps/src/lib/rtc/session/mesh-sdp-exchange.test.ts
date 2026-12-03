import { describe, expect, it, vi } from "vitest";
import { MeshPeerDialer } from "@/lib/rtc/session/mesh-peer-dialer";
import { MeshPeerRegistry, type MeshPeerEntry } from "@/lib/rtc/session/mesh-peer-registry";
import type { IceMode } from "@/lib/rtc/types";
import {
  acceptMeshAnswer,
  acceptMeshOffer,
  type MeshSdpExchange,
} from "@/lib/rtc/session/mesh-sdp-exchange";
import type { TurnCredentials } from "@/lib/rtc/types";

function exchangeFor(
  signalingState: RTCSignalingState,
  setRemoteDescription: ReturnType<typeof vi.fn>,
  log: MeshSdpExchange["log"],
): MeshSdpExchange {
  const pc = {
    signalingState,
    setRemoteDescription,
    addIceCandidate: vi.fn(async () => undefined),
  } as unknown as RTCPeerConnection;
  const entry = { pc, pendingIce: [] } as unknown as MeshPeerEntry;
  return {
    getPeer: () => entry,
    createEntry: () => entry,
    formatInbound: (payload) => payload as RTCSessionDescriptionInit,
    formatOutbound: (description) => description,
    sendSignal: async () => undefined,
    onSignalError: () => undefined,
    onSignaled: () => undefined,
    dropPeer: () => undefined,
    needsRelayCredentials: () => false,
    prepareRelay: async () => undefined,
    log,
  };
}

const answer = { type: "answer" as const, sdp: "v=0\r\n" };

describe("acceptMeshAnswer", () => {
  it("ignores an answer that arrives in stable and does not set the remote description", async () => {
    const setRemoteDescription = vi.fn(async () => undefined);
    const logs: Array<{ event: string; details?: unknown }> = [];
    await acceptMeshAnswer(
      exchangeFor("stable", setRemoteDescription, (event, details) =>
        logs.push({ event, details }),
      ),
      "peer-z",
      answer,
    );
    expect(setRemoteDescription).not.toHaveBeenCalled();
    expect(logs).toContainEqual({
      event: "answer-ignored",
      details: { remoteId: "peer-z", signalingState: "stable" },
    });
  });

  it("applies an answer while the local offer is still outstanding", async () => {
    const setRemoteDescription = vi.fn(async () => undefined);
    await acceptMeshAnswer(
      exchangeFor("have-local-offer", setRemoteDescription, () => undefined),
      "peer-z",
      answer,
    );
    expect(setRemoteDescription).toHaveBeenCalledWith(answer);
  });
});

const TURN: TurnCredentials = {
  urls: ["turn:turn.example:3478"],
  username: "user",
  credential: "cred",
  ttl: 3600,
};

const offer = { type: "offer" as const, sdp: "v=0\r\n" };

function answerablePc(): RTCPeerConnection {
  const pc = {
    connectionState: "new",
    iceConnectionState: "new",
    signalingState: "stable" as RTCSignalingState,
    localDescription: null as RTCSessionDescription | null,
    remoteDescription: null as RTCSessionDescription | null,
    getSenders: () => [],
    close: () => undefined,
    setRemoteDescription: async function (desc: RTCSessionDescriptionInit) {
      this.remoteDescription = desc as RTCSessionDescription;
      this.signalingState = "have-remote-offer";
    },
    createAnswer: async () => ({ type: "answer" as const, sdp: "v=0\r\n" }),
    setLocalDescription: async function (desc: RTCSessionDescriptionInit) {
      this.localDescription = desc as RTCSessionDescription;
      if (desc.type === "answer") this.signalingState = "stable";
    },
    addIceCandidate: async () => undefined,
    createDataChannel: () => ({ close: () => undefined }),
  };
  return pc as unknown as RTCPeerConnection;
}

function offerExchange(mint: "ok" | "fail") {
  const peers = new MeshPeerRegistry(undefined);
  const logs: Array<{ event: string; details?: unknown }> = [];
  const answers: string[] = [];
  const dialer = new MeshPeerDialer({
    channel: "collab",
    rtcSettings: () => ({
      stunUrls: "stun:stun.example:3478",
      turnAvailable: true,
      forceRelay: true,
    }),
    peers,
    createPeerConnection: () => answerablePc(),
    localPeerId: () => "peer-a",
    isInitiator: () => false,
    log: (event, details) => logs.push({ event, details }),
    formatOutbound: (description) => description,
    sendSignal: async () => undefined,
    onRemoteSignalError: () => undefined,
    removePeer: (id) => {
      peers.close(id);
    },
    wirePeerConnection: () => undefined,
  });
  const exchange: MeshSdpExchange = {
    getPeer: (id) => peers.get(id),
    createEntry: (id, name, initiator) => dialer.createEntry(id, name, initiator),
    needsRelayCredentials: () => dialer.needsRelayCredentials(),
    prepareRelay: async () => {
      if (mint === "ok") dialer.setTurn(TURN);
    },
    formatInbound: (payload) => payload as RTCSessionDescriptionInit,
    formatOutbound: (description) => description,
    sendSignal: async (_to, type) => {
      if (type === "answer") answers.push(type);
    },
    onSignalError: () => undefined,
    onSignaled: () => undefined,
    dropPeer: (id) => {
      peers.close(id);
    },
    log: (event, details) => logs.push({ event, details }),
  };
  return { exchange, peers, logs, answers };
}

describe("acceptMeshOffer", () => {
  it("creates a relay peer connection when the credential mint succeeds", async () => {
    const { exchange, peers, answers } = offerExchange("ok");
    await acceptMeshOffer(exchange, "peer-z", "Ada", offer);
    expect(peers.get("peer-z")?.mode).toBe("relay");
    expect(answers).toEqual(["answer"]);
  });

  it("drops the offer and creates no peer connection when the mint fails", async () => {
    const { exchange, peers, logs, answers } = offerExchange("fail");
    await acceptMeshOffer(exchange, "peer-z", "Ada", offer);
    expect(peers.size).toBe(0);
    expect(answers).toEqual([]);
    expect(logs).toContainEqual({
      event: "offer-dropped",
      details: { from: "peer-z", reason: "relay-credentials-missing" },
    });
  });

  it("applies an offer on a fresh connection when the stored peer is closed", async () => {
    const { exchange, peers, answers } = offerExchange("ok");
    const closed = answerablePc();
    (closed as { signalingState: RTCSignalingState }).signalingState = "closed";
    peers.add("peer-z", peerEntry(closed));
    await acceptMeshOffer(exchange, "peer-z", "Ada", offer);
    expect(peers.get("peer-z")?.pc).not.toBe(closed);
    expect(peers.get("peer-z")?.pc.signalingState).toBe("stable");
    expect(answers).toEqual(["answer"]);
  });

  it("lets the binding open send slots after the offer and before the answer", async () => {
    const { exchange, peers } = offerExchange("ok");
    const steps: string[] = [];
    const pc = answerablePc();
    const applyOffer = pc.setRemoteDescription.bind(pc);
    pc.setRemoteDescription = async (desc) => {
      steps.push("offer");
      await applyOffer(desc);
    };
    pc.createAnswer = (async () => {
      steps.push("answer");
      return { type: "answer", sdp: "v=0\r\n" };
    }) as RTCPeerConnection["createAnswer"];
    exchange.prepareAnswer = async (target) => {
      expect(target).toBe(pc);
      await Promise.resolve();
      steps.push("prepare");
    };
    peers.add("peer-z", peerEntry(pc));
    await acceptMeshOffer(exchange, "peer-z", "Ada", offer);
    expect(steps).toEqual(["offer", "prepare", "answer"]);
  });

  it("arms the recovery timer when setRemoteDescription fails", async () => {
    const { exchange, peers } = offerExchange("ok");
    const signaled: string[] = [];
    exchange.onSignaled = (id) => signaled.push(id);
    const pc = answerablePc();
    pc.setRemoteDescription = async () => {
      throw new Error("invalid sdp line");
    };
    peers.add("peer-z", peerEntry(pc));
    await expect(acceptMeshOffer(exchange, "peer-z", "Ada", offer)).rejects.toThrow(
      /invalid sdp line/,
    );
    expect(signaled).toEqual(["peer-z"]);
  });
});

function peerEntry(pc: RTCPeerConnection, mode: IceMode = "direct"): MeshPeerEntry {
  return {
    name: "Ada",
    pc,
    mode,
    relayFallbackTried: false,
    initiator: false,
    pendingIce: [],
    signalSent: false,
  };
}

describe("acceptMeshAnswer closed peer", () => {
  it("drops a closed peer instead of setting the remote description", async () => {
    const { exchange, peers } = offerExchange("ok");
    const closed = answerablePc();
    (closed as { signalingState: RTCSignalingState }).signalingState = "closed";
    const setRemoteDescription = vi.fn(async () => undefined);
    closed.setRemoteDescription = setRemoteDescription;
    peers.add("peer-z", peerEntry(closed));
    await acceptMeshAnswer(exchange, "peer-z", answer);
    expect(setRemoteDescription).not.toHaveBeenCalled();
    expect(peers.get("peer-z")).toBeUndefined();
  });
});

describe("acceptMeshOffer repeated offer", () => {
  it("answers a repeated identical offer with the existing answer, without renegotiating", async () => {
    const localAnswer = { type: "answer" as const, sdp: "v=0 answer\r\n" };
    const pc = {
      signalingState: "stable",
      remoteDescription: { type: "offer", sdp: offer.sdp },
      localDescription: localAnswer,
      setRemoteDescription: vi.fn(async () => undefined),
      setLocalDescription: vi.fn(async () => undefined),
      createAnswer: vi.fn(async () => localAnswer),
    } as unknown as RTCPeerConnection;
    const entry = { pc, pendingIce: [] } as unknown as MeshPeerEntry;
    const sendSignal = vi.fn(async () => undefined);
    const exchange: MeshSdpExchange = {
      ...exchangeFor("stable", vi.fn(), () => undefined),
      getPeer: () => entry,
      createEntry: () => entry,
      sendSignal,
    };

    await acceptMeshOffer(exchange, "peer-z", "Zed", offer);

    expect(sendSignal).toHaveBeenCalledWith("peer-z", "answer", localAnswer);
    expect(pc.setRemoteDescription).not.toHaveBeenCalled();
    expect(pc.createAnswer).not.toHaveBeenCalled();
  });

  it("treats an offer as repeated when only candidate lines differ", async () => {
    const localAnswer = { type: "answer" as const, sdp: "v=0 answer\r\n" };
    const base = "v=0\r\no=- 111 2 IN IP4 127.0.0.1\r\ns=-\r\n";
    const pc = {
      signalingState: "stable",
      remoteDescription: {
        type: "offer",
        sdp: `${base}a=candidate:1 1 udp 1 10.0.0.1 1 typ host\r\n`,
      },
      localDescription: localAnswer,
      setRemoteDescription: vi.fn(async () => undefined),
      setLocalDescription: vi.fn(async () => undefined),
      createAnswer: vi.fn(async () => localAnswer),
    } as unknown as RTCPeerConnection;
    const entry = { pc, pendingIce: [] } as unknown as MeshPeerEntry;
    const sendSignal = vi.fn(async () => undefined);
    const exchange: MeshSdpExchange = {
      ...exchangeFor("stable", vi.fn(), () => undefined),
      getPeer: () => entry,
      createEntry: () => entry,
      sendSignal,
    };
    const resent = {
      type: "offer" as const,
      sdp: `${base}a=candidate:2 1 udp 1 10.0.0.2 2 typ host\r\na=end-of-candidates\r\n`,
    };

    await acceptMeshOffer(exchange, "peer-z", "Zed", resent);

    expect(sendSignal).toHaveBeenCalledWith("peer-z", "answer", localAnswer);
    expect(pc.setRemoteDescription).not.toHaveBeenCalled();
  });

  it("renegotiates when the offer differs (an ICE restart)", async () => {
    const localAnswer = { type: "answer" as const, sdp: "v=0 answer\r\n" };
    const pc = {
      signalingState: "stable",
      remoteDescription: { type: "offer", sdp: "v=0 old\r\n" },
      localDescription: localAnswer,
      setRemoteDescription: vi.fn(async () => undefined),
      setLocalDescription: vi.fn(async () => undefined),
      createAnswer: vi.fn(async () => localAnswer),
    } as unknown as RTCPeerConnection;
    const entry = { pc, pendingIce: [] } as unknown as MeshPeerEntry;
    const exchange: MeshSdpExchange = {
      ...exchangeFor("stable", vi.fn(), () => undefined),
      getPeer: () => entry,
      createEntry: () => entry,
    };

    await acceptMeshOffer(exchange, "peer-z", "Zed", offer);

    expect(pc.setRemoteDescription).toHaveBeenCalledWith(offer);
    expect(pc.createAnswer).toHaveBeenCalled();
  });
});
