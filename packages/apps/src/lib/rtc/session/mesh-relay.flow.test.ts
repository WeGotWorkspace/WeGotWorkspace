import { afterEach, describe, expect, it, vi } from "vitest";
import { RtcPeerMesh, type RtcPeerMeshOptions } from "@/lib/rtc/session/peer-mesh";
import type { HttpSignalingClient } from "@/lib/rtc/signaling/http-client";
import { netClassForJoin } from "@/lib/rtc/net-probe-session";
import { RELAY_ASK_MS, RELAY_ASK_PHP_MS } from "@/lib/rtc/session/ice-recovery";
import { PrincipalLinkRegistry } from "@/lib/rtc/session/principal-link-registry";

vi.mock("@/lib/rtc/log", () => ({ rtcLog: vi.fn() }));
vi.mock("@/lib/rtc/telemetry/selected-pair", () => ({ logSelectedPairTelemetry: vi.fn() }));
vi.mock("@/lib/rtc/net-probe-session", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/rtc/net-probe-session")>();
  return { ...actual, netClassForJoin: vi.fn(async () => "open") };
});

function stubPeerConnection(): RTCPeerConnection {
  const pc = {
    connectionState: "new",
    iceConnectionState: "new",
    signalingState: "stable",
    localDescription: null,
    remoteDescription: null,
    onicecandidate: null,
    ontrack: null,
    onconnectionstatechange: null as ((event: Event) => void) | null,
    oniceconnectionstatechange: null as ((event: Event) => void) | null,
    getSenders: () => [],
    close: vi.fn(),
    addTrack: vi.fn(),
    createOffer: vi.fn(async () => ({ type: "offer" as const, sdp: "v=0\r\n" })),
    createAnswer: vi.fn(async () => ({ type: "answer" as const, sdp: "v=0\r\n" })),
    setLocalDescription: vi.fn(async function (
      this: { signalingState: string },
      desc: { type?: string },
    ) {
      if (desc.type === "offer") this.signalingState = "have-local-offer";
    }),
    setRemoteDescription: vi.fn(async () => {}),
    addIceCandidate: vi.fn(async () => {}),
    setConfiguration: vi.fn(),
    restartIce: vi.fn(),
    createDataChannel: vi.fn(() => ({
      binaryType: "blob",
      onmessage: null as ((event: MessageEvent) => void) | null,
      close: vi.fn(),
      send: vi.fn(),
    })),
  };
  return pc as unknown as RTCPeerConnection;
}

function meshWith(
  net: "symmetric" | "unknown" | "open",
  options?: {
    forceRelay?: boolean;
    channel?: "meet" | "collab";
    sessionKey?: string | null;
    refreshRtcSettings?: RtcPeerMeshOptions["refreshRtcSettings"];
    peerLinks?: RtcPeerMeshOptions["peerLinks"];
  },
) {
  vi.mocked(netClassForJoin).mockResolvedValue(net);
  const order: string[] = [];
  const relay = vi.fn(async (input: { reason: string; target: string }) => {
    order.push(`relay:${input.reason}:${input.target}`);
    return {
      turn: { urls: ["turn:turn.example:3478"], username: "user", credential: "cred", ttl: 3600 },
    };
  });
  const send = vi.fn(async (input: { type: string }) => {
    if (input.type === "offer") order.push("offer");
    return { ok: true };
  });
  const signaling = {
    join: vi.fn(async (input: { peerId?: string }) => ({
      peerId: input.peerId ?? "peer-z",
      peers: [{ id: "peer-a", name: "Ada" }],
      sessionKey: options?.sessionKey ?? null,
    })),
    poll: vi.fn(async () => ({ peers: [{ id: "peer-a", name: "Ada" }], messages: [] })),
    send,
    leave: vi.fn(async () => ({ ok: true })),
    relay,
  };
  const configs: RTCConfiguration[] = [];
  const mesh = new RtcPeerMesh({
    channel: options?.channel ?? "meet",
    room: "room-1",
    initiatorRule: "higherId",
    signaling: signaling as unknown as HttpSignalingClient,
    rtcSettings: {
      stunUrls: "stun:stun.example:3478",
      turnAvailable: true,
      forceRelay: options?.forceRelay === true,
    },
    refreshRtcSettings: options?.refreshRtcSettings,
    peerLinks: options?.peerLinks,
    ports: {
      createPeerConnection: (config) => {
        configs.push(config);
        return stubPeerConnection();
      },
    },
  });
  return { mesh, order, relay, configs };
}

describe("mesh relay requests", () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  it("requests relay before the first offer when the pre-check is bad", async () => {
    const { mesh, order, relay } = meshWith("symmetric");
    await mesh.join({ name: "Host", peerId: "peer-z" });
    expect(relay).toHaveBeenCalledWith(
      expect.objectContaining({ reason: "precheck", target: "*", net: "symmetric" }),
    );
    expect(order[0]).toBe("relay:precheck:*");
    expect(order.indexOf("offer")).toBeGreaterThan(0);
    await mesh.leave();
  });

  it("force relay mints TURN and sets relay policy before the first offer on an open path", async () => {
    const { mesh, order, relay, configs } = meshWith("open", { forceRelay: true });
    await mesh.join({ name: "Host", peerId: "peer-z" });
    expect(relay).toHaveBeenCalledWith(
      expect.objectContaining({ reason: "precheck", target: "*", net: "open" }),
    );
    expect(order[0]).toBe("relay:precheck:*");
    expect(order.indexOf("offer")).toBeGreaterThan(0);
    expect(configs[0]?.iceTransportPolicy).toBe("relay");
    expect(configs[0]?.iceServers?.[0]).toMatchObject({
      urls: ["turn:turn.example:3478"],
      username: "user",
    });
    await mesh.leave();
  });

  it("force relay from a guest refresh mints TURN before the first offer", async () => {
    const { mesh, order, configs } = meshWith("open", {
      sessionKey: "sk-1",
      refreshRtcSettings: async () => ({
        stunUrls: "stun:stun.example:3478",
        turnAvailable: true,
        forceRelay: true,
      }),
    });
    await mesh.join({ name: "Guest", peerId: "peer-z" });
    expect(order[0]).toBe("relay:precheck:*");
    expect(configs[0]?.iceTransportPolicy).toBe("relay");
    await mesh.leave();
  });

  it("force relay on collab also mints before the first offer", async () => {
    const { mesh, order, configs } = meshWith("open", { forceRelay: true, channel: "collab" });
    await mesh.join({ name: "Host", peerId: "peer-z" });
    expect(order[0]).toBe("relay:precheck:*");
    expect(configs[0]?.iceTransportPolicy).toBe("relay");
    await mesh.leave();
  });

  it("a Docs relay ask after a force-relay join reuses the precheck credential", async () => {
    const { mesh, relay } = meshWith("open", { forceRelay: true, channel: "collab" });
    await mesh.join({ name: "Host", peerId: "peer-z" });
    const response = await mesh.postRelay({ target: "peer-a", reason: "timeout" });
    expect(response.turn).toMatchObject({ credential: "cred" });
    expect(relay).toHaveBeenCalledTimes(1);
    await mesh.leave();
  });

  it("Docs relay asks for several peers share one mint", async () => {
    const { mesh, relay } = meshWith("symmetric", { channel: "collab" });
    await mesh.join({ name: "Host", peerId: "peer-z" });
    await Promise.all([
      mesh.postRelay({ target: "peer-a", reason: "timeout" }),
      mesh.postRelay({ target: "peer-b", reason: "timeout" }),
    ]);
    await mesh.postRelay({ target: "peer-c", reason: "timeout" });
    expect(relay).toHaveBeenCalledTimes(1);
    await mesh.leave();
  });

  it("requests relay once when a pair fails", async () => {
    const { mesh, relay } = meshWith("unknown");
    await mesh.join({ name: "Host", peerId: "peer-z" });
    const pc = mesh.getPeerConnection("peer-a") as RTCPeerConnection & {
      iceConnectionState: RTCIceConnectionState;
      oniceconnectionstatechange: ((event: Event) => void) | null;
    };
    const fail = () => {
      pc.iceConnectionState = "failed";
      pc.oniceconnectionstatechange?.(new Event("ice"));
    };
    fail();
    await vi.waitFor(() => expect(relay).toHaveBeenCalledTimes(1));
    expect(relay).toHaveBeenCalledWith(
      expect.objectContaining({ reason: "failed", target: "peer-a" }),
    );
    fail();
    await Promise.resolve();
    expect(relay).toHaveBeenCalledTimes(1);
    await mesh.leave();
  });

  it("a Meet pair that signals over PHP waits 5 s before the relay ask", async () => {
    vi.useFakeTimers();
    try {
      // Ada has no presence link to this tab (guest, other Team): the dial runs over PHP.
      const { mesh, relay, order } = meshWith("unknown", {
        peerLinks: { admit: () => true, links: new PrincipalLinkRegistry() },
      });
      await mesh.join({ name: "Host", peerId: "peer-z" });
      await vi.advanceTimersByTimeAsync(0);
      expect(order).toContain("offer");

      await vi.advanceTimersByTimeAsync(RELAY_ASK_MS);
      expect(relay).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(RELAY_ASK_PHP_MS - RELAY_ASK_MS);
      expect(relay).toHaveBeenCalledWith(
        expect.objectContaining({ reason: "timeout", target: "peer-a" }),
      );
      await mesh.leave();
    } finally {
      vi.useRealTimers();
    }
  });

  it("a mesh without peer links keeps the 2 s relay wait", async () => {
    vi.useFakeTimers();
    try {
      const { mesh, relay } = meshWith("unknown", { forceRelay: false });
      await mesh.join({ name: "Host", peerId: "peer-z" });
      await vi.advanceTimersByTimeAsync(RELAY_ASK_MS);
      expect(relay).toHaveBeenCalledWith(
        expect.objectContaining({ reason: "timeout", target: "peer-a" }),
      );
      await mesh.leave();
    } finally {
      vi.useRealTimers();
    }
  });
});
