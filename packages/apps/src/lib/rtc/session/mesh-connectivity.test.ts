import { describe, expect, it, vi } from "vitest";
import {
  addPeerRelaySlot,
  hostFromSurface,
  type MeshConnectivityHost,
  type MeshSurface,
} from "@/lib/rtc/session/mesh-connectivity";
import { RELAY_SLOT_STREAM_ID, relaySlotOf } from "@/lib/rtc/session/media-send-slots";

const OFFER_SDP = [
  "v=0",
  "m=video 9 UDP/TLS/RTP/SAVPF 96",
  "a=mid:1",
  "a=msid:cam cam-track",
  "m=video 9 UDP/TLS/RTP/SAVPF 96",
  "a=mid:2",
  "a=msid:random slot-track",
  "",
].join("\r\n");

function fakePc() {
  const listeners = new Set<() => void>();
  const slot = { mid: null as string | null, sender: { track: null } };
  const pc = {
    signalingState: "stable" as RTCSignalingState,
    localDescription: null as RTCSessionDescriptionInit | null,
    addTransceiver: vi.fn(() => slot),
    createOffer: vi.fn(async () => ({ type: "offer" as const, sdp: OFFER_SDP })),
    setLocalDescription: vi.fn(async (description: RTCSessionDescriptionInit) => {
      slot.mid = "2";
      pc.localDescription = description;
      pc.signalingState = "have-local-offer";
    }),
    addEventListener: (_type: string, listener: () => void) => listeners.add(listener),
    removeEventListener: (_type: string, listener: () => void) => listeners.delete(listener),
  };
  const answer = () => {
    pc.signalingState = "stable";
    for (const listener of [...listeners]) listener();
  };
  return { pc: pc as unknown as RTCPeerConnection, raw: pc, slot, answer };
}

function hostFor(pc: RTCPeerConnection, initiator: boolean) {
  const sendOffer = vi.fn(async () => {});
  const host = {
    peerEntry: () => ({ pc }),
    isInitiator: () => initiator,
    formatOutbound: (description: RTCSessionDescriptionInit) => description,
    sendOffer,
    schedule: setTimeout,
    cancel: clearTimeout,
    log: vi.fn(),
  } as unknown as MeshConnectivityHost;
  return { host, sendOffer };
}

describe("addPeerRelaySlot", () => {
  it("adds the slot, re-offers once without an ICE restart, and returns the mid once answered", async () => {
    const link = fakePc();
    const { host, sendOffer } = hostFor(link.pc, true);
    const result = addPeerRelaySlot(host, "bob");
    await vi.waitFor(() => expect(sendOffer).toHaveBeenCalledTimes(1));
    expect(link.raw.createOffer).toHaveBeenCalledWith();
    const sent = (sendOffer.mock.calls[0] as unknown[])[1] as RTCSessionDescriptionInit;
    expect(sent.sdp).toContain(`a=msid:${RELAY_SLOT_STREAM_ID} slot-track`);
    expect(sent.sdp).toContain("a=msid:cam cam-track");
    // The local description keeps the browser's own stream id.
    expect(link.raw.localDescription?.sdp).toBe(OFFER_SDP);
    link.answer();
    await expect(result).resolves.toBe("2");
    expect(relaySlotOf(link.pc)).toBe(link.slot);
  });

  it("does nothing on the answering side", async () => {
    const link = fakePc();
    const { host, sendOffer } = hostFor(link.pc, false);
    await expect(addPeerRelaySlot(host, "bob")).resolves.toBeNull();
    expect(link.raw.addTransceiver).not.toHaveBeenCalled();
    expect(sendOffer).not.toHaveBeenCalled();
  });

  it("waits for a stable connection before it adds the slot", async () => {
    const link = fakePc();
    link.raw.signalingState = "have-remote-offer";
    const { host, sendOffer } = hostFor(link.pc, true);
    await expect(addPeerRelaySlot(host, "bob")).resolves.toBeNull();
    expect(link.raw.addTransceiver).not.toHaveBeenCalled();
    expect(sendOffer).not.toHaveBeenCalled();
  });

  it("offers again after a failed first offer", async () => {
    const link = fakePc();
    const { host, sendOffer } = hostFor(link.pc, true);
    link.raw.setLocalDescription.mockRejectedValueOnce(new Error("boom"));
    await expect(addPeerRelaySlot(host, "bob")).resolves.toBeNull();
    const second = addPeerRelaySlot(host, "bob");
    await vi.waitFor(() => expect(sendOffer).toHaveBeenCalledTimes(1));
    link.answer();
    await expect(second).resolves.toBe("2");
    expect(link.raw.addTransceiver).toHaveBeenCalledTimes(1);
  });

  it("re-offers only once per connection", async () => {
    const link = fakePc();
    const { host, sendOffer } = hostFor(link.pc, true);
    const first = addPeerRelaySlot(host, "bob");
    await vi.waitFor(() => expect(sendOffer).toHaveBeenCalledTimes(1));
    link.answer();
    await first;
    await expect(addPeerRelaySlot(host, "bob")).resolves.toBe("2");
    expect(sendOffer).toHaveBeenCalledTimes(1);
  });
});

describe("hostFromSurface", () => {
  it("logs once when a peer is given up on, and passes every failed dial on (#2985)", () => {
    const log = vi.fn();
    const noteFailedDial = vi.fn();
    const surface = {
      options: { room: "room", signaling: {} },
      log,
      dialClock: { noteFailedDial, noteDialOk: vi.fn() },
    } as unknown as MeshSurface;
    const host = hostFromSurface(surface);
    for (const count of [1, 2, 3]) host.noteDialFailed?.("peer", count);
    expect(noteFailedDial.mock.calls).toEqual([
      ["peer", 1],
      ["peer", 2],
      ["peer", 3],
    ]);
    expect(log.mock.calls).toEqual([["peer-given-up", { remoteId: "peer", count: 2 }]]);
  });
});
