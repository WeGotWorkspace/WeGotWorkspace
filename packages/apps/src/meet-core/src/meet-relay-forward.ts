import { relaySlotOf } from "@/lib/rtc/session/media-send-slots";
import type { MeetDcView } from "@/lib/rtc/session/meet-data-channel";
import { meetRelayFrame, type MeetRelayLimitation } from "@/lib/rtc/session/meet-relay-frames";
import { relayMayYield, type RelayPriority } from "@/lib/rtc/session/relay-priority";
import { linkConnected, type MeetRelayTreeHost } from "@/meet-core/src/meet-relay-host";
import { MEET_RELAY_TUNING } from "@/meet-core/src/meet-relay-plan";
import { hintEncodingForView, hintPeerCount } from "@/meet-core/src/meet-video-hints";
import { effectiveSendProfile } from "@/meet-core/src/meet-video-sender";

/** Default source height when the receiver does not report one yet. */
const SOURCE_HEIGHT_FALLBACK = 720;

/**
 * After giving way (#2816), a child of the old plan gets nothing on its slot
 * for at most this long: until the old sender's empty plan says it moved the
 * child off this relay. One slot carries one track per link, and the child
 * shows it as the sender it last heard `relay-via` from.
 */
export const MEET_RELAY_HANDOVER_MS = 2000;

/**
 * Relay role (#2562): forward one sender's camera to the children it planned,
 * each on the relay slot of the link to that child, sized to that child's
 * view. Audio never passes here. One sender at a time: a plan from anyone
 * else is dropped while a plan from the current sender stands, unless that
 * sender has a higher relay priority (#2816). Then this tab gives way, break
 * before make: the old plan ends first (its sender hears `relay-cap` false and
 * sends its children direct or to its other relay), then the new one starts.
 * A relay keeps a sender at least `yieldHoldMs` before it gives way again.
 *
 * A plan with `c: "frames"` (#2634) leaves the relay slots empty: the frames
 * carrier copies the sender's encoded frames to the same children instead.
 * This class still owns the plan, the source and the children's holds.
 */
export class MeetRelayForward {
  /** The sender this tab relays for, or null. */
  private source: string | null = null;
  private kids: Record<string, MeetDcView> = Object.create(null);
  /**
   * The children the source's plan named, also those this tab did not know yet
   * (#2729): at call start the plan can name a child before its link here is up.
   * The tick adds them once they are in the roster; the plan is not sent again.
   */
  private planned: Record<string, MeetDcView> = Object.create(null);
  /** The current plan is in frames mode: no relay slot carries anything. */
  private frames = false;
  /** Bumped whenever the plan, the source or a child's hold changes; an older apply stops. */
  private generation = 0;
  /** Last applied parameters per child, so a tick does not repeat `setParameters`. */
  private readonly applied = new Map<string, string>();
  /** Children that fell back: their slot stays empty until this time. */
  private readonly fellBackUntil = new Map<string, number>();
  private lastHealthAt = Number.NEGATIVE_INFINITY;
  private applying = false;
  /** An apply was asked for while one ran: run once more for the latest generation. */
  private applyAgain = false;
  /** `replaceTrack(null)` calls still in flight; an apply waits for them first. */
  private clearing: Promise<unknown>[] = [];
  /** The plan this tab gave way from, and its children, until that sender let go. */
  private handover: { from: string; kids: Set<string>; until: number } | null = null;
  /** When this tab started serving the current source. */
  private sourceSince = Number.NEGATIVE_INFINITY;

  constructor(
    private readonly host: MeetRelayTreeHost,
    /** The sender changed (or ended): caps go out again. */
    private readonly onSourceChange: () => void,
    /** Frames mode: children the frames carrier forwards to now, for the health report. */
    private readonly framesForwarding: () => number = () => 0,
    /** A remote's announced relay priority (#2816); 0 when it sent none. */
    private readonly priorityOf: (remoteId: string) => RelayPriority = () => 0,
  ) {}

  relayingFor(): string | null {
    return this.source;
  }

  /** The current plan forwards encoded frames, not the RTP track. */
  forwardsFrames(): boolean {
    return this.source !== null && this.frames;
  }

  /** Children of the current plan that are not held direct. */
  servedKids(): string[] {
    return Object.keys(this.kids).filter((kid) => this.serves(kid));
  }

  /**
   * A plan from `remoteId` would be taken now: this tab relays for nobody,
   * already for `remoteId`, or would give way to it. `relay-cap` follows this.
   */
  wouldTake(remoteId: string): boolean {
    if (this.source === null || this.source === remoteId) return true;
    return this.yieldsTo(remoteId);
  }

  private yieldsTo(remoteId: string): boolean {
    if (this.source === null) return true;
    return relayMayYield({
      current: this.priorityOf(this.source),
      asking: this.priorityOf(remoteId),
      since: this.sourceSince,
      now: this.host.clock.now(),
    });
  }

  /** A `relay-plan` from `from`. Returns false when it was dropped. */
  onPlan(from: string, kids: Record<string, MeetDcView>, frames = false): boolean {
    if (Object.keys(kids).length === 0) {
      if (this.source === from) this.stop();
      else if (this.handover?.from === from) {
        // The sender this tab gave way from moved its children off: they may get the new one now.
        this.handover = null;
        void this.apply();
      }
      return true;
    }
    if (this.source !== null && this.source !== from) {
      if (!this.yieldsTo(from)) return false;
      // Break before make: the old sender's children stop here first. Its
      // `relay-cap` turns false below, so it re-plans them at once.
      const old = this.source;
      const oldKids = new Set(Object.keys(this.kids));
      this.release();
      this.handover = {
        from: old,
        kids: oldKids,
        until: this.host.clock.now() + MEET_RELAY_HANDOVER_MS,
      };
    }
    const roster = new Set(this.host.peerIds());
    const me = this.host.myId();
    const next = Object.create(null) as Record<string, MeetDcView>;
    for (const [id, view] of Object.entries(kids)) {
      if (id !== from && id !== me && roster.has(id)) next[id] = view;
    }
    for (const id of Object.keys(this.kids)) if (!(id in next)) this.clear(id);
    const changed = this.source !== from;
    if (frames && !this.frames) for (const id of Object.keys(next)) this.clear(id);
    this.generation += 1;
    if (changed) {
      this.sourceSince = this.host.clock.now();
      // The new sender hears health at once, so it tells its children of this relay sooner.
      this.lastHealthAt = Number.NEGATIVE_INFINITY;
    }
    this.source = from;
    this.planned = kids;
    this.kids = next;
    this.frames = frames;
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
    delete this.planned[remoteId];
    if (remoteId in this.kids) {
      this.generation += 1;
      delete this.kids[remoteId];
      this.applied.delete(remoteId);
    }
    this.fellBackUntil.delete(remoteId);
  }

  stop(): void {
    const had = this.source !== null;
    this.release();
    if (had) this.onSourceChange();
  }

  /** End the current plan without telling anyone: the caller does. */
  private release(): void {
    this.generation += 1;
    this.handover = null;
    for (const id of Object.keys(this.kids)) this.clear(id);
    this.kids = Object.create(null);
    this.planned = Object.create(null);
    this.frames = false;
    this.source = null;
    this.sourceSince = Number.NEGATIVE_INFINITY;
  }

  /** Re-apply every child and, every 2 s, report health. */
  async tick(): Promise<void> {
    if (this.source === null) return;
    if (this.plannedJoined()) this.onPlan(this.source, this.planned, this.frames);
    await this.apply();
    const now = this.host.clock.now();
    if (now - this.lastHealthAt >= MEET_RELAY_TUNING.healthIntervalMs) {
      this.lastHealthAt = now;
      await this.reportHealth();
    }
  }

  /** A child the plan named is in the roster now, but not served yet. */
  private plannedJoined(): boolean {
    const roster = new Set(this.host.peerIds());
    const me = this.host.myId();
    return Object.keys(this.planned).some(
      (id) => !(id in this.kids) && id !== this.source && id !== me && roster.has(id),
    );
  }

  private clear(kid: string): void {
    this.applied.delete(kid);
    const pc = this.host.pc(kid);
    const slot = pc ? relaySlotOf(pc) : null;
    if (slot?.sender.track) this.clearing.push(slot.sender.replaceTrack(null).catch(() => {}));
  }

  /** A child of the plan this tab gave way from, while its old sender has not let go yet. */
  private inHandover(kid: string): boolean {
    if (!this.handover) return false;
    if (this.host.clock.now() >= this.handover.until) {
      this.handover = null;
      return false;
    }
    return this.handover.kids.has(kid);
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
    if (this.applying) {
      this.applyAgain = true;
      return;
    }
    this.applying = true;
    try {
      do {
        this.applyAgain = false;
        // Slots the last change emptied are empty before any of them gets a new track.
        while (this.clearing.length > 0) await Promise.all(this.clearing.splice(0));
        if (this.source === null || this.frames) return;
        await this.applyOnce();
      } while (this.applyAgain);
    } finally {
      this.applying = false;
    }
  }

  private async applyOnce(): Promise<void> {
    const generation = this.generation;
    const receiver = this.sourceReceiver();
    const track = receiver?.track ?? null;
    const height =
      (receiver ? await this.host.stats.frameHeight(receiver) : null) ?? SOURCE_HEIGHT_FALLBACK;
    for (const [kid, view] of Object.entries(this.kids)) {
      if (generation !== this.generation) {
        this.applyAgain = true;
        return;
      }
      await this.applyKid(kid, view, track, height, generation);
    }
  }

  private async applyKid(
    kid: string,
    view: MeetDcView,
    track: MediaStreamTrack | null,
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
    // Nor does one the sender this tab gave way from may still show this slot as its own.
    if (held || !track || !linkConnected(pc) || relayed || this.inHandover(kid)) {
      this.clear(kid);
      return;
    }
    if (slot.sender.track !== track) {
      await slot.sender.replaceTrack(track);
      // A change landed meanwhile: keep the track only if it is still this plan's camera.
      if (
        generation !== this.generation &&
        (!this.serves(kid) || this.sourceReceiver()?.track !== track)
      ) {
        this.clear(kid);
        return;
      }
    }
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
    if (this.frames) {
      // Copying bytes costs no encode: only a leak (more children than planned) is bad.
      const enc = this.framesForwarding();
      this.host.send(source, meetRelayFrame({ t: "relay-health", lim: "none", enc }));
      return;
    }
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
