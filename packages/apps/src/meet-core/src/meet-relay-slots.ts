import { adoptRelaySlot } from "@/lib/rtc/session/media-send-slots";
import { meetRelayFrame } from "@/lib/rtc/session/meet-relay-frames";

/**
 * When a call link gets its relay slot (#2562). Each side sends `relay-cap`
 * (also with `ok: false`) to say it understands relay frames. Once both sides
 * did on the same connection, the offering side adds the slot with one
 * re-offer and names it with `relay-slot {mid}`. A link where either side
 * never sends `relay-cap` (switch off, older client) gets no slot. State is
 * kept per connection, so a replaced connection starts over.
 */
export type MeetRelaySlotsHost = {
  pc: (remoteId: string) => RTCPeerConnection | null;
  /** This side makes the offers on the link (the mesh initiator). */
  offers: (remoteId: string) => boolean;
  /** Offering side: add the slot and re-offer. Null when this side does not offer or not now. */
  addRelaySlot: (remoteId: string) => Promise<string | null>;
  send: (remoteId: string, frame: object) => void;
};

type LinkCaps = { sent: boolean; received: boolean; pending: boolean; named: boolean };

export class MeetRelaySlots {
  private readonly links = new WeakMap<RTCPeerConnection, LinkCaps>();

  constructor(private readonly host: MeetRelaySlotsHost) {}

  private caps(pc: RTCPeerConnection): LinkCaps {
    let caps = this.links.get(pc);
    if (!caps) {
      caps = { sent: false, received: false, pending: false, named: false };
      this.links.set(pc, caps);
    }
    return caps;
  }

  /** This side sent `relay-cap` on the link's current connection. */
  capSent(remoteId: string): void {
    const pc = this.host.pc(remoteId);
    if (!pc) return;
    this.caps(pc).sent = true;
    this.sync(remoteId);
  }

  /** The far side's `relay-cap` arrived on `pc`. */
  capReceived(remoteId: string, pc: RTCPeerConnection): void {
    this.caps(pc).received = true;
    this.sync(remoteId);
  }

  /**
   * The far side named the slot (`relay-slot {mid}`) on `pc`. Only the
   * answering side takes it: the offering side added its own slot, and a
   * name from the far side could point at the camera transceiver.
   */
  slotNamed(remoteId: string, mid: string, pc: RTCPeerConnection): void {
    if (this.host.offers(remoteId)) return;
    adoptRelaySlot(pc, mid);
  }

  /** Add the slot when both sides have sent `relay-cap`. Safe to call on every tick. */
  sync(remoteId: string): void {
    const pc = this.host.pc(remoteId);
    if (!pc) return;
    const caps = this.caps(pc);
    if (!caps.sent || !caps.received || caps.pending || caps.named) return;
    caps.pending = true;
    void this.host
      .addRelaySlot(remoteId)
      .then((mid) => {
        if (!mid || this.host.pc(remoteId) !== pc) return;
        this.host.send(remoteId, meetRelayFrame({ t: "relay-slot", mid }));
        caps.named = true;
      })
      .catch(() => {})
      .finally(() => {
        caps.pending = false;
      });
  }
}
