import { relaySlotOf } from "@/lib/rtc/session/media-send-slots";
import { meetRelayFrame, type MeetRelayDirectWhy } from "@/lib/rtc/session/meet-relay-frames";
import { linkConnected, type MeetRelayTreeHost } from "@/meet-core/src/meet-relay-host";
import { MEET_RELAY_TUNING } from "@/meet-core/src/meet-relay-plan";

type ChildState = {
  relay: string;
  viaAt: number;
  /** Frames decoded on the relay slot when `relay-via` came; -1 until first read. */
  baseline: number;
  lastFrames: number;
  lastProgressAt: number;
  swapped: boolean;
  directTrack: MediaStreamTrack | null;
  relayedTrack: MediaStreamTrack | null;
};

/**
 * Child role (#2562): show a sender's camera from the relay that sender
 * named. The tile keeps showing the sender; only the track inside the
 * sender's stream changes, after relayed frames decode. Falls back to direct
 * video on a 1 s stall, a relay link that is down, or no start within 5 s,
 * and then ignores relay roles for that sender for 30 s.
 */
export class MeetRelayChild {
  private readonly states = new Map<string, ChildState>();
  private readonly holdUntil = new Map<string, number>();
  private ticking = false;

  constructor(private readonly host: MeetRelayTreeHost) {}

  /** For tests and the e2e: sender → relay this tab shows it through. */
  served(): Record<string, { relay: string; swapped: boolean }> {
    return Object.fromEntries(
      [...this.states].map(([sender, state]) => [
        sender,
        { relay: state.relay, swapped: state.swapped },
      ]),
    );
  }

  /** `relay-via` from `sender`, over the sender's own connection. */
  onVia(sender: string, relay: string | null): void {
    const state = this.states.get(sender);
    if (relay === null) {
      if (state) this.swapBack(sender, state);
      this.states.delete(sender);
      return;
    }
    const now = this.host.clock.now();
    if ((this.holdUntil.get(sender) ?? Number.NEGATIVE_INFINITY) > now) return;
    if (relay === sender || relay === this.host.myId()) return;
    if (!this.host.peerIds().includes(relay)) return;
    if (state?.relay === relay) return;
    if (state) this.swapBack(sender, state);
    this.states.set(sender, {
      relay,
      viaAt: now,
      baseline: -1,
      lastFrames: -1,
      lastProgressAt: now,
      swapped: false,
      directTrack: null,
      relayedTrack: null,
    });
  }

  peerLeft(remoteId: string): void {
    this.states.delete(remoteId);
    this.holdUntil.delete(remoteId);
    for (const [sender, state] of [...this.states]) {
      if (state.relay === remoteId) this.fallBack(sender, state, "link");
    }
  }

  stop(): void {
    for (const [sender, state] of [...this.states]) this.swapBack(sender, state);
    this.states.clear();
  }

  async tick(): Promise<void> {
    if (this.ticking) return;
    this.ticking = true;
    try {
      for (const [sender, state] of [...this.states]) await this.check(sender, state);
    } finally {
      this.ticking = false;
    }
  }

  private async check(sender: string, state: ChildState): Promise<void> {
    const pc = this.host.pc(state.relay);
    const slot = pc ? relaySlotOf(pc) : null;
    const connected = linkConnected(pc);
    let frames = 0;
    if (slot) {
      try {
        frames = await this.host.stats.framesDecoded(slot.receiver);
      } catch {
        frames = 0;
      }
    }
    if (this.states.get(sender) !== state) return;
    const now = this.host.clock.now();
    if (state.baseline < 0) {
      state.baseline = frames;
      state.lastFrames = frames;
    } else if (frames > state.lastFrames) {
      state.lastFrames = frames;
      state.lastProgressAt = now;
    }
    if (!state.swapped) {
      if (!pc) this.fallBack(sender, state, "link");
      else if (slot && connected && frames > state.baseline) this.swapIn(sender, state, slot);
      else if (now - state.viaAt > MEET_RELAY_TUNING.startTimeoutMs) {
        this.fallBack(sender, state, "start");
      }
      return;
    }
    if (!connected) this.fallBack(sender, state, "link");
    else if (now - state.lastProgressAt > MEET_RELAY_TUNING.stallMs) {
      this.fallBack(sender, state, "stall");
    }
  }

  private swapIn(sender: string, state: ChildState, slot: RTCRtpTransceiver): void {
    const stream = this.host.remoteStream(sender);
    const relayed = slot.receiver.track;
    if (!stream || !relayed) return;
    const direct = stream.getVideoTracks().filter((track) => track !== relayed);
    for (const track of direct) stream.removeTrack(track);
    if (!stream.getTracks().includes(relayed)) stream.addTrack(relayed);
    state.directTrack = direct[0] ?? null;
    state.relayedTrack = relayed;
    state.swapped = true;
    state.lastProgressAt = this.host.clock.now();
    this.host.rebind(stream);
    this.host.send(sender, meetRelayFrame({ t: "relay-ok", relay: state.relay }));
  }

  /** The sender's own camera receiver, when the swap kept no reference. */
  private directTrackOf(sender: string): MediaStreamTrack | null {
    const pc = this.host.pc(sender);
    if (!pc) return null;
    const slot = relaySlotOf(pc);
    const transceiver = pc
      .getTransceivers()
      .find((candidate) => candidate !== slot && candidate.receiver.track?.kind === "video");
    return transceiver?.receiver.track ?? null;
  }

  private swapBack(sender: string, state: ChildState): void {
    if (!state.swapped) return;
    state.swapped = false;
    const stream = this.host.remoteStream(sender);
    if (!stream) return;
    const direct = state.directTrack ?? this.directTrackOf(sender);
    if (state.relayedTrack) stream.removeTrack(state.relayedTrack);
    if (direct && !stream.getTracks().includes(direct)) stream.addTrack(direct);
    this.host.rebind(stream);
  }

  private fallBack(sender: string, state: ChildState, why: MeetRelayDirectWhy): void {
    this.swapBack(sender, state);
    this.states.delete(sender);
    this.holdUntil.set(sender, this.host.clock.now() + MEET_RELAY_TUNING.holdMs);
    const frame = meetRelayFrame({ t: "relay-direct", why, sender });
    this.host.send(sender, frame);
    this.host.send(state.relay, frame);
  }
}
