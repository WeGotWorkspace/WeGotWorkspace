import { describe, expect, it, vi } from "vitest";
import {
  ICE_BATCH_MS,
  icePayloadCandidates,
  IceOutbound,
  peerAcceptsIceBatch,
} from "@/lib/rtc/session/ice-batch";
import { createRtcSignalingClient } from "@/lib/rtc/signaling/create-client";
import type { HttpSignalingFetch } from "@/lib/rtc/signaling/http-client";
import type { RtcPeerCap } from "@/lib/rtc/types";

const one = { candidate: "candidate:1 1 udp 1 1.1.1.1 9 typ host", sdpMid: "0" };
const two = { candidate: "candidate:2 1 udp 1 1.1.1.1 9 typ host", sdpMid: "0" };

describe("icePayloadCandidates", () => {
  it("accepts one candidate, a batch object, and a bare array", () => {
    expect(icePayloadCandidates(one)).toEqual([one]);
    expect(icePayloadCandidates({ candidates: [one, two] })).toEqual([one, two]);
    expect(icePayloadCandidates([one, two])).toEqual([one, two]);
    expect(icePayloadCandidates({ candidate: "  " })).toEqual([]);
  });
});

describe("IceOutbound", () => {
  it("sends immediately when the peer did not advertise ice-batch", () => {
    const send = vi.fn();
    const outbound = new IceOutbound({ acceptsBatch: () => false, send });
    outbound.note("peer", one);
    expect(send).toHaveBeenCalledWith("peer", one);
  });

  it("flushes a batch after the window", () => {
    vi.useFakeTimers();
    const send = vi.fn();
    const outbound = new IceOutbound({ acceptsBatch: () => true, send, delayMs: 150 });
    outbound.note("peer", one);
    outbound.note("peer", two);
    expect(send).not.toHaveBeenCalled();
    vi.advanceTimersByTime(150);
    expect(send).toHaveBeenCalledWith("peer", { candidates: [one, two] });
    vi.useRealTimers();
  });
});

describe("ice-batch cap negotiation on presence and collab (#2981)", () => {
  /** Caps the current client advertises at join, as the roster mirrors them to peers. */
  async function joinCaps(channel: "principal" | "collab"): Promise<RtcPeerCap[]> {
    const fetchImpl = vi.fn<HttpSignalingFetch>(
      async () => new Response(JSON.stringify({ peerId: "p1", peers: [] }), { status: 200 }),
    );
    const client = createRtcSignalingClient({ channel, apiBase: "/api/v1/rooms", fetchImpl });
    await client.join({ room: "room-1", name: "Ada" });
    return (JSON.parse(String(fetchImpl.mock.calls[0]?.[1]?.body)) as { caps: RtcPeerCap[] }).caps;
  }

  /** Caps of a client released before #2981: no `ice-batch` on these channels. */
  const OLD_CAPS: Record<"principal" | "collab", RtcPeerCap[]> = {
    principal: ["bin"],
    collab: ["bin", "yjs-http", "relay-jit"],
  };

  /** One sender toward one receiver: the messages on the wire and what the receiver applies. */
  function exchange(receiverCaps: RtcPeerCap[] | undefined, sends: { batches: boolean }) {
    vi.useFakeTimers();
    const wire: unknown[] = [];
    const outbound = new IceOutbound({
      acceptsBatch: () => sends.batches && peerAcceptsIceBatch(receiverCaps),
      send: (_remoteId, payload) => wire.push(payload),
    });
    outbound.note("peer", one);
    outbound.note("peer", two);
    vi.advanceTimersByTime(ICE_BATCH_MS);
    vi.useRealTimers();
    return { wire, applied: wire.flatMap((payload) => icePayloadCandidates(payload)) };
  }

  for (const channel of ["principal", "collab"] as const) {
    it(`${channel}: a new client advertises ice-batch`, async () => {
      expect(await joinCaps(channel)).toContain("ice-batch");
    });

    it(`${channel}: new to new sends one batch`, async () => {
      const { wire, applied } = exchange(await joinCaps(channel), { batches: true });
      expect(wire).toEqual([{ candidates: [one, two] }]);
      expect(applied).toEqual([one, two]);
    });

    it(`${channel}: new to old trickles one candidate per message`, () => {
      const { wire, applied } = exchange(OLD_CAPS[channel], { batches: true });
      expect(wire).toEqual([one, two]);
      expect(applied).toEqual([one, two]);
    });

    it(`${channel}: a peer not on the roster yet gets trickle`, () => {
      const { wire } = exchange(undefined, { batches: true });
      expect(wire).toEqual([one, two]);
    });

    it(`${channel}: old to new (an old client trickles) still applies every candidate`, async () => {
      const { wire, applied } = exchange(await joinCaps(channel), { batches: false });
      expect(wire).toEqual([one, two]);
      expect(applied).toEqual([one, two]);
    });
  }
});
