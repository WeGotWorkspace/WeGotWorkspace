import { relaySlotOf } from "@/lib/rtc/session/media-send-slots";
import type { MeetDcView } from "@/lib/rtc/session/meet-data-channel";
import { meetRelayFrame, type MeetRelayLimitation } from "@/lib/rtc/session/meet-relay-frames";
import { linkConnected, type MeetRelayTreeHost } from "@/meet-core/src/meet-relay-host";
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
 */
export class MeetRelayForward {
  /** The sender this tab relays for, or null. */
  private source: string | null = null;
  private kids: Record<string, MeetDcView> = {};
  /** Last applied parameters per child, so a tick does not repeat `setParameters`. */
  private readonly applied = new Map<string, string>();
  /** Children that fell back: their slot stays empty until this time. */
  private readonly fellBackUntil = new Map<string, number>();
  private lastHealthAt = Number.NEGATIVE_INFINITY;
  private applying = false;

  constructor(
    private readonly host: MeetRelayTreeHost,
    /** The sender changed (or ended): caps go out again. */
    private readonly onSourceChange: () => void,
  ) {}

  relayingFor(): string | null {
    return this.source;
  }

  /** A `relay-plan` from `from`. Returns false when it was dropped. */
  onPlan(from: string, kids: Record<string, MeetDcView>): boolean {
    if (Object.keys(kids).length === 0) {
      if (this.source === from) this.stop();
      return true;
    }
    if (this.source !== null && this.source !== from) return false;
    const roster = new Set(this.host.peerIds());
    const me = this.host.myId();
    const next: Record<string, MeetDcView> = {};
    for (const [id, view] of Object.entries(kids)) {
      if (id !== from && id !== me && roster.has(id)) next[id] = view;
    }
    for (const id of Object.keys(this.kids)) if (!(id in next)) this.clear(id);
    const changed = this.source !== from;
    this.source = from;
    this.kids = next;
    if (changed) this.onSourceChange();
    void this.apply();
    return true;
  }

  /** A child fell back: empty its slot at once, without waiting for a new plan. */
  onChildDirect(from: string): void {
    if (!(from in this.kids)) return;
    this.fellBackUntil.set(from, this.host.clock.now() + MEET_RELAY_TUNING.holdMs);
    this.clear(from);
  }

  peerLeft(remoteId: string): void {
    if (remoteId === this.source) {
      this.stop();
      return;
    }
    if (remoteId in this.kids) {
      delete this.kids[remoteId];
      this.applied.delete(remoteId);
    }
    this.fellBackUntil.delete(remoteId);
  }

  stop(): void {
    for (const id of Object.keys(this.kids)) this.clear(id);
    this.kids = {};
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

  private clear(kid: string): void {
    this.applied.delete(kid);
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
    if (this.applying || this.source === null) return;
    this.applying = true;
    try {
      const receiver = this.sourceReceiver();
      const track = receiver?.track ?? null;
      const height =
        (receiver ? await this.host.stats.frameHeight(receiver) : null) ?? SOURCE_HEIGHT_FALLBACK;
      for (const [kid, view] of Object.entries(this.kids)) {
        await this.applyKid(kid, view, track, height);
      }
    } finally {
      this.applying = false;
    }
  }

  private async applyKid(
    kid: string,
    view: MeetDcView,
    track: MediaStreamTrack | null,
    sourceHeight: number,
  ): Promise<void> {
    const pc = this.host.pc(kid);
    const slot = pc ? relaySlotOf(pc) : null;
    if (!pc || !slot) return;
    const held = (this.fellBackUntil.get(kid) ?? Number.NEGATIVE_INFINITY) > this.host.clock.now();
    let relayed = true;
    try {
      relayed = await this.host.stats.pairRelayed(pc);
    } catch {
      relayed = true;
    }
    // A child on a down or TURN link gets nothing: it falls back through its start timeout.
    if (held || !track || !linkConnected(pc) || relayed) {
      this.clear(kid);
      return;
    }
    if (slot.sender.track !== track) await slot.sender.replaceTrack(track);
    const limits = this.host.limits();
    const remotePeers = this.host.peerIds().length;
    const ceiling = effectiveSendProfile({
      remotePeers: hintPeerCount(view, remotePeers),
      limits,
      relayed: false,
      lowData: this.host.lowData(),
    });
    const encoding = hintEncodingForView(view, ceiling);
    const sig = `${sourceHeight}|${JSON.stringify(encoding)}`;
    if (this.applied.get(kid) === sig) return;
    const params = slot.sender.getParameters();
    if (!params.encodings || params.encodings.length === 0) params.encodings = [{}];
    const target = params.encodings[0] as RTCRtpEncodingParameters;
    if (encoding === "paused") {
      target.active = false;
    } else {
      target.active = true;
      target.maxBitrate = encoding.maxBitrate;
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

  /** Slots forwarding a track with an active encoding; idle slots are not counted. */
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
