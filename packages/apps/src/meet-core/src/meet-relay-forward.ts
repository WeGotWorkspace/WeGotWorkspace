import { relaySlotOf } from "@/lib/rtc/session/media-send-slots";
import type { MeetDcView } from "@/lib/rtc/session/meet-data-channel";
import { meetRelayFrame, type MeetRelayLimitation } from "@/lib/rtc/session/meet-relay-frames";
import { linkConnected, type MeetRelayTreeHost } from "@/meet-core/src/meet-relay-host";
import { HYBRID_CARRIER_ENCODING, type HybridKidState } from "@/meet-core/src/meet-relay-hybrid";
import { HYBRID_GATE_TUNING, HybridLinkGate } from "@/meet-core/src/meet-relay-hybrid-gate";
import { MEET_RELAY_TUNING } from "@/meet-core/src/meet-relay-plan";
import { hintEncodingForView, hintPeerCount } from "@/meet-core/src/meet-video-hints";
import { effectiveSendProfile } from "@/meet-core/src/meet-video-sender";

/** Default source height when the receiver does not report one yet. */
const SOURCE_HEIGHT_FALLBACK = 720;

/**
 * Relay role (#2562): forward one sender's camera to the children it planned,
 * each on the relay slot of the link to that child, sized to that child's
 * view. Audio never passes here. One sender at a time: a plan from anyone
 * else is dropped while a plan from the current sender stands.
 *
 * Hybrid (#2566): children the plan names in `fw` get the sender's stream
 * unchanged where this tab can forward. Each starts re-encoded, with a raised
 * bitrate so its link probes up; once the link carries the stream it switches
 * at the sender's next keyframe, when the slot moves to the carrier.
 */
export class MeetRelayForward {
  /** The sender this tab relays for, or null. */
  private source: string | null = null;
  private kids: Record<string, MeetDcView> = Object.create(null);
  /** Children the sender wants forwarded unchanged (#2566). */
  private fw = new Set<string>();
  /** Where each child stands in hybrid forwarding, as last applied. */
  private readonly modes = new Map<string, HybridKidState>();
  /** Per child: does its link carry the forwarded stream (#2566)? */
  private readonly gate = new HybridLinkGate();
  /** Bumped whenever the plan, the source or a child's hold changes; an older apply stops. */
  private generation = 0;
  /** Last applied parameters per child, so a tick does not repeat `setParameters`. */
  private readonly applied = new Map<string, string>();
  /** Children that fell back: their slot stays empty until this time. */
  private readonly fellBackUntil = new Map<string, number>();
  private lastHealthAt = Number.NEGATIVE_INFINITY;
  private applying = false;
  private applyAgain = false;

  constructor(
    private readonly host: MeetRelayTreeHost,
    /** The sender changed (or ended): caps go out again. */
    private readonly onSourceChange: () => void,
  ) {}

  relayingFor(): string | null {
    return this.source;
  }

  /** A `relay-plan` from `from`. Returns false when it was dropped. */
  onPlan(from: string, kids: Record<string, MeetDcView>, fw: readonly string[] = []): boolean {
    if (Object.keys(kids).length === 0) {
      if (this.source === from) this.stop();
      return true;
    }
    if (this.source !== null && this.source !== from) return false;
    const roster = new Set(this.host.peerIds());
    const me = this.host.myId();
    const next = Object.create(null) as Record<string, MeetDcView>;
    for (const [id, view] of Object.entries(kids)) {
      if (id !== from && id !== me && roster.has(id)) next[id] = view;
    }
    for (const id of Object.keys(this.kids)) if (!(id in next)) this.clear(id);
    const changed = this.source !== from;
    if (changed && this.source !== null) this.host.hybrid()?.releaseSource(this.source);
    this.generation += 1;
    this.source = from;
    this.kids = next;
    this.fw = new Set(fw.filter((id) => id in next));
    if (changed) this.onSourceChange();
    void this.apply();
    return true;
  }

  /** A child fell back: empty its slot at once, without waiting for a new plan. */
  onChildDirect(from: string): void {
    if (!(from in this.kids)) return;
    this.generation += 1;
    this.fellBackUntil.set(from, this.host.clock.now() + MEET_RELAY_TUNING.holdMs);
    this.clear(from);
  }

  peerLeft(remoteId: string): void {
    if (remoteId === this.source) {
      this.stop();
      return;
    }
    if (remoteId in this.kids) {
      this.generation += 1;
      delete this.kids[remoteId];
      this.applied.delete(remoteId);
    }
    this.gate.drop(remoteId);
    this.fellBackUntil.delete(remoteId);
  }

  stop(): void {
    this.generation += 1;
    for (const id of Object.keys(this.kids)) this.clear(id);
    this.kids = Object.create(null);
    this.fw = new Set();
    if (this.source !== null) this.host.hybrid()?.releaseSource(this.source);
    const had = this.source !== null;
    this.source = null;
    if (had) this.onSourceChange();
  }

  /** Re-apply every child and, every 2 s, report health. */
  async tick(): Promise<void> {
    if (this.source === null) return;
    await this.apply();
    const now = this.host.clock.now();
    if (now - this.lastHealthAt >= MEET_RELAY_TUNING.healthIntervalMs) {
      this.lastHealthAt = now;
      await this.reportHealth();
    }
  }

  /** A child's hybrid state changed (forwarding started): apply its slot now, not at the next tick. */
  applySoon(): void {
    void this.apply();
  }

  /** For the e2e: each child's hybrid state on this relay. */
  hybridModes(): Record<string, HybridKidState> {
    return Object.fromEntries(this.modes);
  }

  /** Forwarded children's keyframe requests go to the sender (#2566). */
  async checkKeyRequests(): Promise<void> {
    const hybrid = this.host.hybrid();
    if (!hybrid) return;
    const forwarding = new Map<string, RTCRtpSender>();
    for (const [kid, mode] of this.modes) {
      const pc = mode === "forwarding" ? this.host.pc(kid) : null;
      const sender = pc ? relaySlotOf(pc)?.sender : null;
      if (sender) forwarding.set(kid, sender);
    }
    if (forwarding.size > 0) await hybrid.checkKeyRequests(forwarding);
  }

  private clear(kid: string): void {
    this.applied.delete(kid);
    this.modes.delete(kid);
    this.gate.drop(kid);
    this.host.hybrid()?.dropKid(kid);
    const pc = this.host.pc(kid);
    const slot = pc ? relaySlotOf(pc) : null;
    if (slot?.sender.track) void slot.sender.replaceTrack(null).catch(() => {});
  }

  /** The sender's camera as this tab receives it: its first non-slot video receiver. */
  private sourceReceiver(): RTCRtpReceiver | null {
    const pc = this.source ? this.host.pc(this.source) : null;
    if (!pc) return null;
    const slot = relaySlotOf(pc);
    const transceiver = pc
      .getTransceivers()
      .find(
        (candidate) =>
          candidate !== slot &&
          candidate.receiver.track?.kind === "video" &&
          candidate.receiver.track.readyState !== "ended",
      );
    return transceiver?.receiver ?? null;
  }

  private async apply(): Promise<void> {
    if (this.source === null) return;
    if (this.applying) {
      this.applyAgain = true;
      return;
    }
    this.applying = true;
    try {
      do {
        this.applyAgain = false;
        await this.applyOnce();
      } while (this.applyAgain && this.source !== null);
    } finally {
      this.applying = false;
    }
  }

  private async applyOnce(): Promise<void> {
    const generation = this.generation;
    const receiver = this.sourceReceiver();
    const height =
      (receiver ? await this.host.stats.frameHeight(receiver) : null) ?? SOURCE_HEIGHT_FALLBACK;
    for (const [kid, view] of Object.entries(this.kids)) {
      if (generation !== this.generation) return;
      await this.applyKid(kid, view, receiver, height, generation);
    }
  }

  /**
   * Hybrid (#2566): where this child stands, and the track its slot encodes.
   * Re-encoded and arming children encode the camera; a forwarded child
   * encodes the carrier, whose own frames carry the sender's frames.
   */
  private hybridTrack(
    kid: string,
    receiver: RTCRtpReceiver,
    sender: RTCRtpSender,
    forward: boolean,
  ): { state: HybridKidState; track: MediaStreamTrack | null } {
    const track = receiver.track;
    const hybrid = this.host.hybrid();
    const source = this.source;
    if (!hybrid || source === null || !hybrid.canForward(kid, receiver, sender)) {
      return { state: "re-encode", track };
    }
    const state = hybrid.setKid(kid, source, receiver, sender, forward);
    if (state !== "forwarding") return { state, track };
    const carrier = hybrid.carrier(source);
    if (carrier) return { state, track: carrier };
    // No carrier: this child stays re-encoded, and the gate waits before it asks the sender again.
    this.gate.stalled(kid, this.host.clock.now());
    return { state: hybrid.setKid(kid, source, receiver, sender, false), track };
  }

  private async applyKid(
    kid: string,
    view: MeetDcView,
    receiver: RTCRtpReceiver | null,
    sourceHeight: number,
    generation: number,
  ): Promise<void> {
    const pc = this.host.pc(kid);
    const slot = pc ? relaySlotOf(pc) : null;
    if (!pc || !slot) return;
    let relayed: boolean;
    try {
      relayed = await this.host.stats.pairRelayed(pc);
    } catch {
      relayed = true;
    }
    // The plan, source or hold changed while this waited: that change already cleared the slot.
    if (generation !== this.generation) return;
    const held = (this.fellBackUntil.get(kid) ?? Number.NEGATIVE_INFINITY) > this.host.clock.now();
    // A child on a down or TURN link gets nothing: it falls back through its start timeout.
    if (held || !receiver?.track || !linkConnected(pc) || relayed) {
      this.clear(kid);
      return;
    }
    const { forward, probe } = await this.gateKid(kid, pc, receiver, slot.sender);
    if (generation !== this.generation) return;
    const { state, track } = this.hybridTrack(kid, receiver, slot.sender, forward);
    this.modes.set(kid, state);
    if (!track) return;
    if (slot.sender.track !== track) {
      await slot.sender.replaceTrack(track);
      if (generation !== this.generation && !this.serves(kid)) {
        this.clear(kid);
        return;
      }
    }
    // A child leaving forwarding switches at the slot's next own keyframe of the camera.
    if (track === receiver.track) this.host.hybrid()?.cameraOn(kid);
    const limits = this.host.limits();
    const remotePeers = this.host.peerIds().length;
    const ceiling = effectiveSendProfile({
      remotePeers: hintPeerCount(view, remotePeers),
      limits,
      relayed: false,
      lowData: this.host.lowData(),
    });
    const encoding = hintEncodingForView(view, ceiling);
    const forwarding = state === "forwarding";
    const sig = forwarding ? "forward" : `${sourceHeight}|${probe}|${JSON.stringify(encoding)}`;
    if (this.applied.get(kid) === sig) return;
    const params = slot.sender.getParameters();
    if (!params.encodings || params.encodings.length === 0) params.encodings = [{}];
    const target = params.encodings[0] as RTCRtpEncodingParameters;
    if (forwarding) {
      // The carrier is already tiny; leave the pacer room for the forwarded stream.
      target.active = true;
      target.maxBitrate = HYBRID_CARRIER_ENCODING.maxBitrate;
      target.maxFramerate = HYBRID_CARRIER_ENCODING.maxFramerate;
      target.scaleResolutionDownBy = 1;
    } else if (encoding === "paused") {
      target.active = false;
    } else {
      target.active = true;
      // Waiting to forward: a higher ceiling makes the link probe for the stream's room.
      target.maxBitrate = probe
        ? Math.max(encoding.maxBitrate, HYBRID_GATE_TUNING.probeBps)
        : encoding.maxBitrate;
      target.maxFramerate = encoding.maxFramerate;
      target.scaleResolutionDownBy = Math.max(1, sourceHeight / encoding.height);
    }
    try {
      await slot.sender.setParameters(params);
      this.applied.set(kid, sig);
    } catch {
      // Applied again on the next tick.
    }
  }

  /**
   * Whether `kid` is forwarded now, or re-encoded while its link probes up.
   * Only a child the plan wants forwarded costs a `getStats` call.
   */
  private async gateKid(
    kid: string,
    pc: RTCPeerConnection,
    receiver: RTCRtpReceiver,
    sender: RTCRtpSender,
  ): Promise<{ forward: boolean; probe: boolean }> {
    const hybrid = this.host.hybrid();
    const want = Boolean(this.fw.has(kid) && hybrid?.canForward(kid, receiver, sender));
    if (hybrid?.takeStalled(kid)) this.gate.stalled(kid, this.host.clock.now());
    let linkBps: number | null = null;
    if (want) {
      try {
        linkBps = await this.host.stats.outgoingBitrate(pc);
      } catch {
        linkBps = null;
      }
      // The live-tier runner's fake devices often report no rate: use the injected budget.
      if (linkBps === null) linkBps = this.host.fixedBudgetBps();
    }
    return this.gate.decide(kid, want, linkBps, this.host.clock.now());
  }

  /** The current source still sends to `kid`, and `kid` is not held direct. */
  private serves(kid: string): boolean {
    if (this.source === null || !(kid in this.kids)) return false;
    return (this.fellBackUntil.get(kid) ?? Number.NEGATIVE_INFINITY) <= this.host.clock.now();
  }

  /**
   * Every relay slot forwarding a track with an active encoding, planned or
   * not: a slot that `clear` failed to empty is the leak the sender's
   * `enc > planned` check catches.
   */
  private forwardingSenders(): RTCRtpSender[] {
    const senders: RTCRtpSender[] = [];
    for (const id of this.host.peerIds()) {
      const pc = this.host.pc(id);
      const sender = pc ? relaySlotOf(pc)?.sender : null;
      if (!sender?.track) continue;
      if (sender.getParameters().encodings?.[0]?.active === false) continue;
      senders.push(sender);
    }
    return senders;
  }

  private async reportHealth(): Promise<void> {
    const source = this.source;
    if (source === null) return;
    const senders = this.forwardingSenders();
    const counts = new Map<MeetRelayLimitation, number>();
    for (const sender of senders) {
      let reason: string | null = null;
      try {
        reason = await this.host.stats.limitation(sender);
      } catch {
        reason = null;
      }
      const lim: MeetRelayLimitation =
        reason === "cpu" || reason === "bandwidth" || reason === "other" ? reason : "none";
      counts.set(lim, (counts.get(lim) ?? 0) + 1);
    }
    let lim: MeetRelayLimitation = "none";
    for (const [reason, count] of counts) if (count > (counts.get(lim) ?? 0)) lim = reason;
    this.host.send(source, meetRelayFrame({ t: "relay-health", lim, enc: senders.length }));
  }
}
