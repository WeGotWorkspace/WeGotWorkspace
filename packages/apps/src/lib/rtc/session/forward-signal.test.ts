import { beforeEach, describe, expect, it, vi } from "vitest";

import { anchorOf } from "@/lib/rtc/session/forward-anchor";
import { FWD_RECEIVE_PER_S } from "@/lib/rtc/session/forward-budget";
import type { FwdFrame } from "@/lib/rtc/session/forward-frame";
import {
  FWD_ANCHOR_WAIT_MS,
  FWD_ANSWER_WAIT_MS,
  ForwardSignal,
  type ForwardOptions,
  type ForwardSignalHost,
} from "@/lib/rtc/session/forward-signal";
import { ManualClock } from "@/lib/rtc/session/test-utils/manual-clock";
import type { RtcPeerDescriptor } from "@/lib/rtc/types";

const exchange = vi.hoisted(() => ({
  acceptMeshOffer: vi.fn(async () => undefined),
  acceptMeshAnswer: vi.fn(async () => undefined),
  acceptMeshIce: vi.fn(async () => undefined),
}));
vi.mock("@/lib/rtc/session/mesh-sdp-exchange", () => exchange);

const fingerprintCheck = vi.hoisted(() => ({ calls: 0 }));
vi.mock("@/lib/rtc/session/forward-fingerprint", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/rtc/session/forward-fingerprint")>();
  return {
    ...actual,
    descriptionMatchesFingerprint: (payload: unknown, fp: string | undefined) => {
      fingerprintCheck.calls += 1;
      return actual.descriptionMatchesFingerprint(payload, fp);
    },
  };
});

const ROOM = "m_room";
const hex = (byte: string) => Array.from({ length: 32 }, () => byte).join(":");
const fpOf = (byte: string) => `sha-256 ${hex(byte)}`;
const sdpWith = (type: "offer" | "answer", byte: string) => ({
  type,
  sdp: `v=0\r\na=fingerprint:sha-256 ${hex(byte)}\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n`,
});

const FP: Record<string, string> = { me: "0A", s: "1B", x: "2C", y: "3D", z: "4E" };

function peer(id: string, extra: Partial<RtcPeerDescriptor> = {}): RtcPeerDescriptor {
  return { id, name: id, caps: ["fwd"], fp: fpOf(FP[id] ?? "FF"), ...extra };
}

type Harness = ReturnType<typeof harness>;

function harness(opts: { peers?: RtcPeerDescriptor[]; forward?: Partial<ForwardOptions> } = {}) {
  const clock = new ManualClock();
  const state = {
    peers: opts.peers ?? [peer("s"), peer("x"), peer("y"), peer("z")],
    open: new Set<string>(["s"]),
    connecting: new Set<string>(),
    connected: new Set<string>(["s"]),
    pcs: new Map<string, RTCPeerConnection>(),
  };
  const frames: Array<{ to: string; frame: FwdFrame }> = [];
  const http: Array<{ to: string; type: string; payload: unknown }> = [];
  const logs: Array<{ event: string; details: unknown }> = [];
  const onForwardAnswer = vi.fn();
  const host: ForwardSignalHost = {
    room: ROOM,
    getMyId: () => "me",
    myFingerprint: () => fpOf(FP.me!),
    getRoomPeers: () => state.peers,
    open: (id) => state.open.has(id),
    connecting: (id) => state.connecting.has(id),
    connected: (id) => state.connected.has(id),
    sendFrame: (to, frame) => {
      if (!state.open.has(to)) return false;
      frames.push({ to, frame });
      return true;
    },
    peerConnection: (id) => state.pcs.get(id) ?? null,
    sendSignal: async (to, type, payload) => {
      http.push({ to, type, payload });
    },
    exchange: () => ({}) as never,
    signalsEnabled: () => true,
    kickPoll: vi.fn(),
    onForwardAnswer,
    scheduleTimeout: clock.scheduleTimeout,
    cancelTimeout: clock.cancelTimeout,
    now: () => clock.now,
    log: (event, details) => logs.push({ event, details }),
  };
  const admit = vi.fn((id: string) => id !== "z");
  const signal = new ForwardSignal(host, { admit, ...opts.forward });
  return { clock, state, frames, http, logs, signal, admit, onForwardAnswer };
}

function deliver(
  h: Harness,
  from: string,
  type: string,
  payload: unknown,
  sponsor = "s",
  to = "me",
) {
  return h.signal.onFrame(
    sponsor,
    JSON.stringify({ t: "fwd", v: 1, op: "deliver", from, to, type, payload }),
  );
}

async function settle(): Promise<void> {
  for (let i = 0; i < 5; i += 1) await Promise.resolve();
}

function reasons(h: Harness): unknown[] {
  return h.logs.map((l) => (l.details as { reason?: string } | undefined)?.reason ?? l.event);
}

beforeEach(() => {
  exchange.acceptMeshOffer.mockClear();
  exchange.acceptMeshAnswer.mockClear();
  exchange.acceptMeshIce.mockClear();
  fingerprintCheck.calls = 0;
});

describe("ForwardSignal receiver (#2546)", () => {
  it("applies a forwarded offer whose fingerprint matches the sender's roster fp", async () => {
    const h = harness();
    expect(deliver(h, "x", "offer", sdpWith("offer", FP.x!))).toBe(true);
    await settle();
    expect(exchange.acceptMeshOffer).toHaveBeenCalledWith(
      expect.anything(),
      "x",
      "x",
      sdpWith("offer", FP.x!),
    );
  });

  it("drops an offer whose fingerprint differs from the roster fp and keeps the pair off forwarding", async () => {
    const h = harness();
    deliver(h, "x", "offer", sdpWith("offer", FP.s!));
    await settle();
    expect(exchange.acceptMeshOffer).not.toHaveBeenCalled();
    expect(h.logs.map((l) => l.event)).toContain("fwd-fingerprint-mismatch");
    expect(h.signal.carries("x")).toBe(false);
  });

  it("drops a forwarded offer for a connected link", async () => {
    const h = harness();
    h.state.connected.add("x");
    deliver(h, "x", "offer", sdpWith("offer", FP.x!));
    deliver(h, "x", "ice", { candidate: "c" });
    await settle();
    expect(exchange.acceptMeshOffer).not.toHaveBeenCalled();
    expect(exchange.acceptMeshIce).not.toHaveBeenCalled();
    expect(reasons(h)).toContain("connected");
  });

  it("drops deliver frames beyond the receiver cap before parsing", async () => {
    const h = harness();
    for (let i = 0; i < FWD_RECEIVE_PER_S + 20; i += 1)
      deliver(h, "x", "answer", sdpWith("answer", FP.x!));
    await settle();
    expect(fingerprintCheck.calls).toBe(FWD_RECEIVE_PER_S);
    expect(reasons(h).filter((r) => r === "rate")).toHaveLength(20);
  });

  it("drops a frame that claims to be from the sponsor or this tab, or is for someone else", async () => {
    const h = harness();
    deliver(h, "s", "offer", sdpWith("offer", FP.s!));
    deliver(h, "me", "offer", sdpWith("offer", FP.me!));
    deliver(h, "x", "offer", sdpWith("offer", FP.x!), "s", "y");
    await settle();
    expect(exchange.acceptMeshOffer).not.toHaveBeenCalled();
    expect(reasons(h).filter((r) => r === "address")).toHaveLength(3);
  });

  it("drops frames from a sender without fp or fwd, and from a sponsor off the roster", async () => {
    const h = harness({
      peers: [peer("s"), peer("x", { fp: undefined }), peer("y", { caps: [] })],
    });
    deliver(h, "x", "offer", sdpWith("offer", FP.x!));
    deliver(h, "y", "ice", { candidate: "c" });
    deliver(h, "x", "offer", sdpWith("offer", FP.x!), "ghost");
    await settle();
    expect(exchange.acceptMeshOffer).not.toHaveBeenCalled();
    expect(exchange.acceptMeshIce).not.toHaveBeenCalled();
    expect(reasons(h)).toEqual(["no-fp", "no-fp", "unknown-sponsor"]);
  });

  it("does not apply what the app does not admit", async () => {
    const h = harness();
    deliver(h, "z", "offer", sdpWith("offer", FP.z!));
    await settle();
    expect(h.admit).toHaveBeenCalledWith("z");
    expect(exchange.acceptMeshOffer).not.toHaveBeenCalled();
    expect(reasons(h)).toContain("not-admitted");
  });

  it("drops every type other than offer, answer and ice and every send with from", async () => {
    const h = harness();
    for (const type of ["bye", "chat", "relay"]) deliver(h, "x", type, {});
    h.signal.onFrame(
      "s",
      JSON.stringify({
        t: "fwd",
        v: 1,
        op: "send",
        from: "x",
        to: "y",
        type: "offer",
        payload: {},
      }),
    );
    await settle();
    expect(h.frames).toHaveLength(0);
    expect(reasons(h).every((r) => r === "parse")).toBe(true);
  });

  it("waits for the roster for an unknown sender, then applies in order", async () => {
    const h = harness();
    deliver(h, "n", "offer", sdpWith("offer", "5F"));
    await settle();
    expect(exchange.acceptMeshOffer).not.toHaveBeenCalled();
    h.state.peers = [...h.state.peers, { id: "n", name: "n", caps: ["fwd"], fp: fpOf("5F") }];
    h.state.pcs.set("n", {} as RTCPeerConnection);
    h.signal.onRoster();
    deliver(h, "n", "ice", { candidate: "c" });
    await settle();
    expect(exchange.acceptMeshOffer).toHaveBeenCalledTimes(1);
    expect(exchange.acceptMeshIce).toHaveBeenCalledTimes(1);
    expect(exchange.acceptMeshOffer.mock.invocationCallOrder[0]!).toBeLessThan(
      exchange.acceptMeshIce.mock.invocationCallOrder[0]!,
    );
  });

  it("neither forwards nor accepts while the policy does not advertise fwd", async () => {
    const h = harness({ forward: { advertise: () => false } });
    expect(deliver(h, "x", "offer", sdpWith("offer", FP.x!))).toBe(true);
    await settle();
    expect(exchange.acceptMeshOffer).not.toHaveBeenCalled();
    expect(await h.signal.route("x", "offer", sdpWith("offer", FP.me!))).toBe(false);
  });

  it("never uses a row the app vetoes as anchor or sponsor, and drops what it sends", async () => {
    const h = harness({ forward: { eligible: (peer) => !peer.name.startsWith("__wgw_knock__:") } });
    h.state.peers = h.state.peers.map((p) =>
      p.id === "s" ? { ...p, name: "__wgw_knock__:Eve" } : p,
    );
    for (const to of ["x", "y", "z"])
      expect(await h.signal.route(to, "offer", sdpWith("offer", FP.me!))).toBe(false);
    h.state.peers = h.state.peers.map((p) =>
      p.id === "x" ? { ...p, name: "__wgw_knock__:Mallory" } : p,
    );
    h.state.open.add("y");
    deliver(h, "x", "offer", sdpWith("offer", FP.x!), "y");
    await settle();
    expect(exchange.acceptMeshOffer).not.toHaveBeenCalled();
  });

  it("leaves non-fwd messages to the app", () => {
    const h = harness();
    expect(h.signal.onFrame("s", JSON.stringify({ t: "chat", text: "hi" }))).toBe(false);
  });
});

describe("ForwardSignal sender (#2546)", () => {
  function target(h: Harness): string {
    const ids = ["me", ...h.state.peers.map((p) => p.id)];
    const to = ["x", "y", "z"].find(
      (id) => anchorOf(ROOM, "me", ids) !== id && anchorOf(ROOM, id, ids) !== "me",
    );
    if (!to) throw new Error("no non-anchor target");
    return to;
  }

  function offeringPc(): RTCPeerConnection {
    return {
      signalingState: "have-local-offer",
      localDescription: { type: "offer", sdp: "v=0" },
    } as never;
  }

  it("sends through a sponsor, and an answer ends the wait", async () => {
    const h = harness();
    const to = target(h);
    expect(await h.signal.route(to, "offer", sdpWith("offer", FP.me!))).toBe(true);
    expect(h.frames[0]).toMatchObject({ to: "s", frame: { op: "send", to, type: "offer" } });
    expect(h.frames[0]!.frame).not.toHaveProperty("from");
    expect(h.signal.carries(to)).toBe(true);
    deliver(h, to, "answer", sdpWith("answer", FP[to]!));
    await settle();
    expect(h.onForwardAnswer).toHaveBeenCalledWith(to);
    h.clock.advance(FWD_ANSWER_WAIT_MS);
    expect(h.http).toHaveLength(0);
  });

  it("resends the offer and its ICE over PHP when no answer comes, and stays there", async () => {
    const h = harness();
    const to = target(h);
    h.state.pcs.set(to, offeringPc());
    await h.signal.route(to, "offer", sdpWith("offer", FP.me!));
    await h.signal.route(to, "ice", { candidate: "c1" });
    h.clock.advance(FWD_ANSWER_WAIT_MS);
    await settle();
    expect(h.http.map((s) => s.type)).toEqual(["offer", "ice"]);
    expect(await h.signal.route(to, "ice", { candidate: "c2" })).toBe(false);
  });

  it("falls back at once on a nack from the sponsor it used", async () => {
    const h = harness();
    const to = target(h);
    h.state.pcs.set(to, offeringPc());
    await h.signal.route(to, "offer", sdpWith("offer", FP.me!));
    h.signal.onFrame("s", JSON.stringify({ t: "fwd", v: 1, op: "nack", to, reason: "budget" }));
    await settle();
    expect(h.http.map((s) => s.type)).toEqual(["offer"]);
  });

  it("never forwards for a connected pair, a non-signal type or a pair moved to PHP", async () => {
    const h = harness();
    const to = target(h);
    expect(await h.signal.route(to, "bye", {})).toBe(false);
    h.state.connected.add(to);
    expect(await h.signal.route(to, "offer", sdpWith("offer", FP.me!))).toBe(false);
    h.state.connected.delete(to);
    h.signal.noteHttpOffer(to);
    expect(await h.signal.route(to, "offer", sdpWith("offer", FP.me!))).toBe(false);
    expect(h.frames).toHaveLength(0);
  });

  it("holds while its anchor connects, then sends through it once open", async () => {
    const h = harness();
    h.state.open.clear();
    h.state.connected.clear();
    const ids = ["me", ...h.state.peers.map((p) => p.id)];
    const anchor = anchorOf(ROOM, "me", ids)!;
    h.state.connecting.add(anchor);
    const to = ["s", "x", "y", "z"].find(
      (id) => id !== anchor && anchorOf(ROOM, id, ids) !== "me",
    )!;
    const routed = h.signal.route(to, "offer", sdpWith("offer", FP.me!));
    await settle();
    expect(h.frames).toHaveLength(0);
    h.state.connecting.delete(anchor);
    h.state.open.add(anchor);
    h.signal.onChannelOpen(anchor);
    expect(await routed).toBe(true);
    expect(h.frames[0]?.to).toBe(anchor);
  });

  it("uses PHP when its anchor does not open in time", async () => {
    const h = harness();
    h.state.open.clear();
    h.state.connected.clear();
    const ids = ["me", ...h.state.peers.map((p) => p.id)];
    const anchor = anchorOf(ROOM, "me", ids)!;
    h.state.connecting.add(anchor);
    const to = ["s", "x", "y", "z"].find(
      (id) => id !== anchor && anchorOf(ROOM, id, ids) !== "me",
    )!;
    const routed = h.signal.route(to, "offer", sdpWith("offer", FP.me!));
    h.clock.advance(FWD_ANCHOR_WAIT_MS);
    h.state.connecting.delete(anchor);
    expect(await routed).toBe(false);
  });
});
