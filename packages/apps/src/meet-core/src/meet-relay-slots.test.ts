import { describe, expect, it, vi } from "vitest";
import { relaySlotOf } from "@/lib/rtc/session/media-send-slots";
import { MeetRelaySlots } from "@/meet-core/src/meet-relay-slots";

function host(pcs: Record<string, RTCPeerConnection>, offers = true) {
  const send = vi.fn();
  const addRelaySlot = vi.fn(async (_id: string) => "4" as string | null);
  return {
    host: { pc: (id: string) => pcs[id] ?? null, offers: () => offers, addRelaySlot, send },
    send,
    addRelaySlot,
  };
}

describe("MeetRelaySlots", () => {
  it("adds the slot only once both sides of the link sent relay-cap", async () => {
    const pc = {} as RTCPeerConnection;
    const fake = host({ bob: pc });
    const slots = new MeetRelaySlots(fake.host);
    slots.capSent("bob");
    expect(fake.addRelaySlot).not.toHaveBeenCalled();
    slots.capReceived("bob", pc);
    await vi.waitFor(() =>
      expect(fake.send).toHaveBeenCalledWith("bob", { t: "relay-slot", mid: "4", v: 1 }),
    );
    expect(fake.addRelaySlot).toHaveBeenCalledTimes(1);
  });

  it("adds no slot when the far side never sends relay-cap", () => {
    const pc = {} as RTCPeerConnection;
    const fake = host({ bob: pc });
    const slots = new MeetRelaySlots(fake.host);
    slots.capSent("bob");
    slots.sync("bob");
    expect(fake.addRelaySlot).not.toHaveBeenCalled();
  });

  it("adds no slot when this side never sent relay-cap (switch off)", () => {
    const pc = {} as RTCPeerConnection;
    const fake = host({ bob: pc });
    const slots = new MeetRelaySlots(fake.host);
    slots.capReceived("bob", pc);
    expect(fake.addRelaySlot).not.toHaveBeenCalled();
  });

  it("starts over on a replaced connection", async () => {
    const first = {} as RTCPeerConnection;
    const second = {} as RTCPeerConnection;
    const pcs: Record<string, RTCPeerConnection> = { bob: first };
    const fake = host(pcs);
    const slots = new MeetRelaySlots(fake.host);
    slots.capSent("bob");
    pcs.bob = second;
    // The cap arrived on the new connection; ours went out on the old one.
    slots.capReceived("bob", second);
    expect(fake.addRelaySlot).not.toHaveBeenCalled();
    slots.capSent("bob");
    await vi.waitFor(() => expect(fake.addRelaySlot).toHaveBeenCalledTimes(1));
  });

  it("retries on sync when the link was not ready to re-offer", async () => {
    const pc = {} as RTCPeerConnection;
    const fake = host({ bob: pc });
    fake.addRelaySlot.mockResolvedValueOnce(null);
    const slots = new MeetRelaySlots(fake.host);
    slots.capSent("bob");
    slots.capReceived("bob", pc);
    await vi.waitFor(() => expect(fake.addRelaySlot).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => {
      slots.sync("bob");
      expect(fake.send).toHaveBeenCalledTimes(1);
    });
    expect(fake.addRelaySlot).toHaveBeenCalledTimes(2);
  });

  it("sends relay-slot on a later sync when send threw", async () => {
    const pc = {} as RTCPeerConnection;
    const fake = host({ bob: pc });
    fake.send.mockImplementationOnce(() => {
      throw new Error("down");
    });
    const slots = new MeetRelaySlots(fake.host);
    slots.capSent("bob");
    slots.capReceived("bob", pc);
    await vi.waitFor(() => expect(fake.send).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => {
      slots.sync("bob");
      expect(fake.send).toHaveBeenCalledTimes(2);
    });
  });

  it("adopts the slot named by relay-slot on the answering side", () => {
    const slot = { mid: "4" } as RTCRtpTransceiver;
    const pc = { getTransceivers: () => [slot] } as unknown as RTCPeerConnection;
    const slots = new MeetRelaySlots(host({ bob: pc }, false).host);
    slots.slotNamed("bob", "4", pc);
    expect(relaySlotOf(pc)).toBe(slot);
  });

  it("ignores relay-slot on the offering side, which names its own slot", () => {
    const camera = { mid: "1" } as RTCRtpTransceiver;
    const pc = { getTransceivers: () => [camera] } as unknown as RTCPeerConnection;
    const slots = new MeetRelaySlots(host({ bob: pc }, true).host);
    slots.slotNamed("bob", "1", pc);
    expect(relaySlotOf(pc)).toBeNull();
  });
});
