import { FRAMES_TUNING } from "@/lib/rtc/frames/frames-tuning";
import { relaySlotOf } from "@/lib/rtc/session/media-send-slots";
import type { MeetDcView } from "@/lib/rtc/session/meet-data-channel";
import {
  meetRelayFrame,
  type MeetFramesCap,
  type MeetRelayFrame,
} from "@/lib/rtc/session/meet-relay-frames";
import type { SendBudgetTier } from "@/lib/rtc/session/send-budget";
import {
  RELAY_PRIORITY_TUNING,
  RelayPriorityHold,
  relayMicRms,
  relayPriority,
  type RelayPriority,
} from "@/lib/rtc/session/relay-priority";
import { MeetAudioSendMeter, videoBudgetBps } from "@/meet-core/src/meet-relay-audio";
import { relayDirectBps } from "@/meet-core/src/meet-relay-direct";
import { MeetRelayChild } from "@/meet-core/src/meet-relay-child";
import { MeetRelayForward } from "@/meet-core/src/meet-relay-forward";
import type { MeetFramesCarrier } from "@/meet-core/src/meet-relay-frames-carrier";
import { linkConnected, type MeetRelayTreeHost } from "@/meet-core/src/meet-relay-host";
import {
  DIRECT_FLOOR_BPS,
  EMPTY_RELAY_PLAN,
  fitPlanBudget,
  MEET_RELAY_TUNING,
  planRelayTree,
  relayHealthBad,
  type RelayHealth,
  type RelayPlan,
  type RelayViewer,
} from "@/meet-core/src/meet-relay-plan";
import { MeetRelaySlots } from "@/meet-core/src/meet-relay-slots";
import type { MeetSendTree } from "@/meet-core/src/meet-send-encoding";

export type { MeetRelayTreeHost } from "@/meet-core/src/meet-relay-host";

/** The child role checks for stalls this often. */
const CHILD_TICK_MS = 200;

/**
 * A child that has not confirmed its relay hears `relay-via` again this often
 * (#2729). A frame sent before the data channel opened is gone, and a child
 * drops a via for a relay it does not know yet; neither tells the sender.
 */
const VIA_RESEND_MS = 2000;

/** The frames carrier runs its receivers' gap timers and expiries this often. */
const FRAMES_TICK_MS = 50;

type Cap = { ok: boolean; pc: RTCPeerConnection };

/**
 * The last plan's inputs as the dev stats beacon reports them. Per viewer:
 * [id, shows my camera, relay-cap (null: none), frame channels open,
 * link connected, direct cost in bps].
 */
export type MeetRelayPlanInputSummary = {
  framesMode: boolean;
  budgetBps: number | null;
  kickIn: number;
  relayBps: number | null;
  viewers: Array<[string, boolean, boolean | null, boolean, boolean, number]>;
  relays: number;
  /** The rung the plan priced a relay at (#2936), null without a tree. */
  relayRungBps: number | null;
  /** Direct links the send budget stepped down (#2839): id → small or off. */
  capped: Record<string, "small" | "off">;
  /** What the plan's direct video plus its relay links cost, in bps. */
  plannedSendBps: number;
  /** Audio taken off a weak device's budget first (#2839), in bps. */
  audioReserveBps: number;
};

/**
 * Relay tree runtime (#2562): one object per call, created only when the
 * admin switch is on. It runs three roles at
 * once: sender (plan, uplift, make before break), relay (`MeetRelayForward`)
 * and child (`MeetRelayChild`). Audio is never touched.
 *
 * With a frames carrier (the join result's `videoFrames`, #2634) a sender
 * that can encode plans in frames mode: only remotes with open frame
 * channels relay or are children, a relay costs the frame stream instead of
 * the uplift, relays get no uplift on RTP, and the plan tells them to copy
 * frames. A sender that cannot encode keeps the RTP carrier.
 */
/** The median of the samples' bps; null when there are none. */
function medianBps(samples: readonly { bps: number }[]): number | null {
  const values = samples.map((sample) => sample.bps).sort((a, b) => a - b);
  if (values.length === 0) return null;
  const mid = Math.floor(values.length / 2);
  return values.length % 2
    ? (values[mid] as number)
    : ((values[mid - 1] as number) + (values[mid] as number)) / 2;
}

export class MeetRelayTree {
  readonly slots: MeetRelaySlots;
  readonly forward: MeetRelayForward;
  readonly child: MeetRelayChild;

  private readonly caps = new Map<string, Cap>();
  /** The `relay-cap` value last sent per remote, and on which connection. */
  private readonly sentCaps = new Map<string, Cap>();
  private readonly health = new Map<string, RelayHealth>();
  private readonly relayHoldUntil = new Map<string, number>();
  private readonly childHoldUntil = new Map<string, number>();
  private plan: RelayPlan = EMPTY_RELAY_PLAN;
  private readonly sentPlans = new Map<string, string>();
  private readonly sentVia = new Map<string, string>();
  /** When `relay-via` last went to each child in `sentVia`. */
  private readonly viaSentAt = new Map<string, number>();
  /**
   * Relays that took this tab's current plan: a relay reports health only to
   * the sender it relays for. Children hear of a relay only after that, so a
   * relay that serves someone else never gets this sender's children.
   */
  private readonly accepted = new Set<string>();
  /** Children that confirmed relayed frames: their direct link is paused. */
  private readonly acked = new Map<string, string>();
  private budget: { at: number; bps: number; est: boolean }[] = [];
  private budgetSince: number | null = null;
  /** A weak device's whole uplink (#2961): per tick, the sum of its links' own estimates. */
  private uplink: { at: number; bps: number }[] = [];
  /** Last `bytesSent` per connection, for the send-rate fallback. */
  private sentBytes = new WeakMap<RTCPeerConnection, { at: number; bytes: number }>();
  private timers: unknown[] = [];
  private planning = false;
  /** The send overrides last handed to the encoder, so an unchanged plan applies nothing. */
  private sentTreeSig = "";
  private planAgain = false;
  /** The current plan sends frames (#2634), not the RTP uplift. */
  private planFrames = false;
  /** What the last plan saw (dev stats beacon only): why a sender has a tree or not. */
  private lastPlanInput: MeetRelayPlanInputSummary | null = null;
  /** Viewers whose frame channels were open at the last plan (frames mode). */
  private framesReadyIds = new Set<string>();
  /** Each remote's announced relay priority (#2816). */
  private readonly priorities = new Map<string, RelayPriority>();
  /** This tab's own priority as a sender, with its hold. */
  private readonly priority = new RelayPriorityHold();
  /** The `relay-prio` value last sent per remote, and on which connection. */
  private readonly sentPriorities = new Map<string, { p: RelayPriority; pc: RTCPeerConnection }>();
  /** The last microphone energy reading, for the speaking check. */
  private micEnergy: { energy: number; duration: number; pc: RTCPeerConnection } | null = null;
  private speaking = false;
  private cpuLimited = false;
  /** What direct video to every shown viewer cost on the last plan, in bps. */
  private allDirectBps = 0;
  /** Each direct link's send budget tier on the last plan (#2839). */
  private budgetTiers = new Map<string, SendBudgetTier>();
  private readonly audio = new MeetAudioSendMeter();

  constructor(
    private readonly host: MeetRelayTreeHost,
    private readonly frames: MeetFramesCarrier | null = null,
  ) {
    this.slots = new MeetRelaySlots({
      pc: (id) => host.pc(id),
      offers: (id) => host.offers(id),
      addRelaySlot: (id) => host.addRelaySlot(id),
      send: (id, frame) => host.send(id, frame),
    });
    this.forward = new MeetRelayForward(
      host,
      () => this.syncCaps(),
      () => this.frames?.forwardingCount() ?? 0,
      (id) => this.priorities.get(id) ?? 0,
    );
    this.child = new MeetRelayChild(host, frames);
  }

  start(): void {
    if (this.timers.length > 0) return;
    const { clock } = this.host;
    this.timers.push(
      clock.setInterval(() => void this.tick(), MEET_RELAY_TUNING.replanIntervalMs),
      clock.setInterval(() => void this.child.tick(), CHILD_TICK_MS),
    );
    if (this.frames) {
      const frames = this.frames;
      this.timers.push(clock.setInterval(() => frames.tick(), FRAMES_TICK_MS));
    }
    this.syncCaps();
    this.syncPriority();
  }

  stop(): void {
    for (const timer of this.timers) this.host.clock.clearInterval(timer);
    this.timers = [];
    this.plan = EMPTY_RELAY_PLAN;
    this.acked.clear();
    this.accepted.clear();
    this.budgetTiers = new Map();
    this.sentTreeSig = "";
    this.planFrames = false;
    this.priority.reset();
    this.sentPriorities.clear();
    this.micEnergy = null;
    this.forward.stop();
    this.child.stop();
    this.frames?.stop();
  }

  /** The per-link overrides `applyMeetSendEncodings` applies for this tab as a sender. */
  sendTree(): MeetSendTree {
    const uplift = new Map<string, number>();
    // In frames mode a relay gets the frame stream; its RTP link stays at its own hint.
    if (!this.planFrames) {
      for (const relay of this.plan.relays.keys()) uplift.set(relay, MEET_RELAY_TUNING.upliftBps);
    }
    const capped = new Map<string, "small" | "off">();
    for (const [id, tier] of this.budgetTiers) if (tier !== "full") capped.set(id, tier);
    return { paused: new Set(this.acked.keys()), uplift, capped };
  }

  /** For tests and the e2e. */
  state(): {
    me: string | null;
    relays: Record<string, string[]>;
    acked: Record<string, string>;
    relayingFor: string | null;
    served: Record<string, { relay: string; swapped: boolean }>;
    /** The last plan's inputs, for the dev stats beacon. */
    planInput: MeetRelayPlanInputSummary | null;
    /** This tab's announced relay priority, and what each remote announced (#2816). */
    priority: { mine: RelayPriority; remotes: Record<string, RelayPriority> };
    /** The frames carrier (#2634), when the join result turned it on. */
    frames: {
      sending: ReturnType<MeetFramesCarrier["sending"]>;
      relaying: ReturnType<MeetFramesCarrier["relaying"]>;
      receiving: ReturnType<MeetFramesCarrier["receiving"]>;
      planFrames: boolean;
    } | null;
  } {
    return {
      me: this.host.myId(),
      relays: Object.fromEntries(this.plan.relays),
      acked: Object.fromEntries(this.acked),
      relayingFor: this.forward.relayingFor(),
      served: this.child.served(),
      planInput: this.lastPlanInput,
      priority: {
        mine: this.priority.current(),
        remotes: Object.fromEntries(this.priorities),
      },
      frames: this.frames
        ? {
            sending: this.frames.sending(),
            relaying: this.frames.relaying(),
            receiving: this.frames.receiving(),
            planFrames: this.planFrames,
          }
        : null,
    };
  }

  /** The Meet data channel to `remoteId` opened (also after a reconnect). */
  channelOpened(remoteId: string): void {
    this.sentCaps.delete(remoteId);
    this.syncCaps();
    this.sentPriorities.delete(remoteId);
    this.syncPriority();
    this.frames?.channelOpened(remoteId);
    // Anything sent before the channel opened was dropped (#2729): plan and via again.
    this.sentPlans.delete(remoteId);
    this.viaSentAt.delete(remoteId);
    this.resendVias();
    this.replanSoon();
  }

  /** A `frames-cap` from `remoteId` (#2634). Dropped without a frames carrier. */
  handleFramesCap(remoteId: string, cap: MeetFramesCap, pc: RTCPeerConnection): void {
    this.frames?.handleCap(remoteId, cap, pc);
  }

  peerLeft(remoteId: string): void {
    this.caps.delete(remoteId);
    this.priorities.delete(remoteId);
    this.sentPriorities.delete(remoteId);
    this.sentCaps.delete(remoteId);
    this.health.delete(remoteId);
    this.accepted.delete(remoteId);
    this.acked.delete(remoteId);
    this.sentPlans.delete(remoteId);
    this.sentVia.delete(remoteId);
    this.viaSentAt.delete(remoteId);
    for (const [kid, relay] of [...this.acked]) if (relay === remoteId) this.acked.delete(kid);
    this.forward.peerLeft(remoteId);
    this.child.peerLeft(remoteId);
    this.frames?.peerLeft(remoteId);
    this.syncRelayFrames();
    this.refreshIfChanged();
    this.replanSoon();
  }

  handleFrame(from: string, frame: MeetRelayFrame, pc: RTCPeerConnection): void {
    switch (frame.t) {
      case "relay-cap":
        this.caps.set(from, { ok: frame.ok, pc });
        this.slots.capReceived(from, pc);
        break;
      case "relay-slot":
        this.slots.slotNamed(from, frame.mid, pc);
        return;
      case "relay-prio":
        // A higher priority may make this tab offer itself to `from` (#2816).
        this.priorities.set(from, frame.p);
        this.syncCaps();
        return;
      case "relay-plan":
        this.forward.onPlan(from, frame.kids, frame.c === "frames");
        this.syncRelayFrames();
        return;
      case "relay-via":
        this.child.onVia(from, frame.relay);
        this.frames?.viaChanged(from);
        return;
      case "relay-ok":
        // Only an ok for the relay this child was last told to use, and that still serves it.
        if (
          frame.relay === this.sentVia.get(from) &&
          this.plan.relays.get(frame.relay)?.includes(from)
        ) {
          this.acked.set(from, frame.relay);
          this.refreshIfChanged();
        }
        return;
      case "relay-direct":
        // The same frame goes to the sender and the relay: act only in the tree it names.
        if (frame.sender === this.forward.relayingFor()) {
          this.forward.onChildDirect(from);
          this.syncRelayFrames();
        }
        if (frame.sender === this.host.myId()) this.childFellBack(from);
        break;
      case "relay-health":
        // Only a planned relay's report counts; one still on its way after the plan ended does not.
        if (!this.plan.relays.has(from)) return;
        this.accepted.add(from);
        this.noteHealth(from, frame.lim, frame.enc);
        break;
    }
    this.replanSoon();
  }

  /** Re-plan now (a view, a pair turning relayed, the camera or share changing). */
  replanSoon(): void {
    void this.replan();
  }

  private async tick(): Promise<void> {
    this.syncCaps();
    for (const id of this.host.peerIds()) this.slots.sync(id);
    await this.sampleBudget();
    await this.samplePriority();
    if (this.host.weakDevice?.()) await this.audio.sampleHost(this.host);
    await this.replan();
    this.syncPriority();
    this.resendVias();
    await this.forward.tick();
    this.syncRelayFrames();
  }

  /** `relay-via` again to children that did not confirm it within `VIA_RESEND_MS`. */
  private resendVias(): void {
    const now = this.host.clock.now();
    for (const [kid, relay] of this.sentVia) {
      if (this.acked.get(kid) === relay) continue;
      if (now - (this.viaSentAt.get(kid) ?? Number.NEGATIVE_INFINITY) < VIA_RESEND_MS) continue;
      this.host.send(kid, meetRelayFrame({ t: "relay-via", relay }));
      this.viaSentAt.set(kid, now);
    }
  }

  /** The frames carrier's relay role follows the accepted plan (#2634). */
  private syncRelayFrames(): void {
    if (!this.frames) return;
    const source = this.forward.forwardsFrames() ? this.forward.relayingFor() : null;
    this.frames.setRelay(source, source === null ? [] : this.forward.servedKids());
  }

  /** This tab sends its camera as frames when the tree runs (#2634). */
  private framesMode(): boolean {
    return this.frames?.canSend() ?? false;
  }

  /**
   * `relay-cap` to every remote whose value or connection changed. A tab that
   * relays for someone offers itself only to a sender it would give way to
   * (#2816); a weak device never relays.
   */
  private syncCaps(): void {
    const mayRelay =
      this.host.mayRelay() &&
      !(this.host.weakDevice?.() ?? false) &&
      !this.host.lowData() &&
      !this.host.sharing();
    for (const id of this.host.peerIds()) {
      const pc = this.host.pc(id);
      if (!pc) continue;
      const ok = mayRelay && this.forward.wouldTake(id);
      const sent = this.sentCaps.get(id);
      if (sent && sent.pc === pc && sent.ok === ok) continue;
      this.host.send(id, meetRelayFrame({ t: "relay-cap", ok }));
      this.sentCaps.set(id, { ok, pc });
      this.slots.capSent(id);
    }
  }

  /** The priority this tab announces as a sender, from what it knows now. */
  private rawPriority(): RelayPriority {
    const budget = this.budgetBps();
    let featured = false;
    for (const stored of this.host.hints().values()) {
      if (stored.view.on && stored.view.feat) featured = true;
    }
    return relayPriority({
      speaking: this.speaking,
      featured,
      weakDevice: this.host.weakDevice?.() ?? false,
      lowBudget: budget !== null && this.allDirectBps > budget,
      cpuLimited: this.cpuLimited,
    });
  }

  /** `relay-prio` to every remote whose value or connection changed (#2816). */
  private syncPriority(): void {
    const p = this.priority.update(this.rawPriority(), this.host.clock.now());
    for (const id of this.host.peerIds()) {
      const pc = this.host.pc(id);
      if (!pc) continue;
      const sent = this.sentPriorities.get(id);
      if (sent && sent.pc === pc && sent.p === p) continue;
      this.host.send(id, meetRelayFrame({ t: "relay-prio", p }));
      this.sentPriorities.set(id, { p, pc });
    }
  }

  /**
   * Whether this tab speaks (its microphone's level over the last tick) and
   * whether its camera encoder is CPU-limited, from one connected link.
   */
  private async samplePriority(): Promise<void> {
    const link = this.host
      .peerIds()
      .map((id) => this.host.pc(id))
      .find((pc) => linkConnected(pc)) as RTCPeerConnection | undefined;
    if (!link) {
      this.speaking = false;
      this.cpuLimited = false;
      this.micEnergy = null;
      return;
    }
    const micOn = this.host.micOn?.() ?? false;
    const reading =
      micOn && this.host.stats.micEnergy
        ? await this.statOrNullValue(
            () => this.host.stats.micEnergy?.(link) ?? Promise.resolve(null),
          )
        : null;
    const before = this.micEnergy;
    this.micEnergy = reading ? { ...reading, pc: link } : null;
    if (!reading || !before || before.pc !== link) {
      this.speaking = false;
    } else {
      const rms = relayMicRms(before, reading);
      this.speaking = rms !== null && rms >= RELAY_PRIORITY_TUNING.speakingRms;
    }
    const camera = (link.getSenders?.() ?? []).find(
      (sender) =>
        sender !== relaySlotOf(link)?.sender &&
        sender.track?.kind === "video" &&
        sender.track.readyState === "live",
    );
    const reason = camera
      ? await this.statOrNullValue(() => this.host.stats.limitation(camera))
      : null;
    this.cpuLimited = this.host.cameraOn() && reason === "cpu";
  }

  private async statOrNullValue<T>(read: () => Promise<T | null>): Promise<T | null> {
    try {
      return await read();
    } catch {
      return null;
    }
  }

  private childFellBack(kid: string): void {
    if (!this.sentVia.has(kid)) return;
    this.acked.delete(kid);
    this.childHoldUntil.set(kid, this.host.clock.now() + MEET_RELAY_TUNING.holdMs);
    this.refreshIfChanged();
  }

  private noteHealth(relay: string, lim: RelayHealth["lim"], enc: number): void {
    const planned = this.plan.relays.get(relay)?.length ?? 0;
    const bad = relayHealthBad({ lim, enc }, planned);
    const before = this.health.get(relay)?.badSince ?? null;
    this.health.set(relay, {
      lim,
      enc,
      badSince: bad ? (before ?? this.host.clock.now()) : null,
    });
  }

  private async sampleBudget(): Promise<void> {
    if (this.host.fixedBudgetBps() !== null) return;
    const now = this.host.clock.now();
    let sampled = false;
    let sentBps = 0;
    let estimatedBps = 0;
    for (const id of this.host.peerIds()) {
      const pc = this.host.pc(id);
      if (!linkConnected(pc)) continue;
      const link = pc as RTCPeerConnection;
      const bps = await this.statOrNull(() => this.host.stats.outgoingBitrate(link));
      if (bps === null) {
        sentBps += await this.sentRate(link, now);
        continue;
      }
      this.budget.push({ at: now, bps, est: true });
      estimatedBps += bps;
      sampled = true;
    }
    // A link without an estimate counts with what it sends now.
    if (sampled) this.uplink.push({ at: now, bps: estimatedBps + sentBps });
    this.uplink = this.uplink.filter(
      (sample) => now - sample.at <= MEET_RELAY_TUNING.budgetWindowMs,
    );
    // No estimate from the browser (Firefox): what this tab sends now is a
    // lower bound on its uplink. Once a tree runs, the paused direct video
    // lowers that rate, so the window stays frozen at what it showed before,
    // also on a tick with no new bytes. The trade-off: while frozen, the budget
    // cannot see the uplink get worse; relay health and the encoder's own
    // limits are the signals then.
    if (!sampled && this.plan.relays.size > 0) return;
    if (!sampled && sentBps > 0) {
      this.budget.push({ at: now, bps: sentBps, est: false });
      sampled = true;
    }
    if (sampled && this.budgetSince === null) this.budgetSince = now;
    this.budget = this.budget.filter(
      (sample) => now - sample.at <= MEET_RELAY_TUNING.budgetWindowMs,
    );
    // One tick without a sample keeps the window; it starts over only once it is empty.
    if (this.budget.length === 0) this.budgetSince = null;
  }

  /** Bits per second sent on `pc` since the last sample; 0 on the first or after a reset. */
  private async sentRate(pc: RTCPeerConnection, now: number): Promise<number> {
    const bytes = await this.statOrNull(() => this.host.stats.bytesSent(pc));
    if (bytes === null) return 0;
    const last = this.sentBytes.get(pc);
    this.sentBytes.set(pc, { at: now, bytes });
    if (!last || now <= last.at || bytes < last.bytes) return 0;
    return ((bytes - last.bytes) * 8 * 1000) / (now - last.at);
  }

  private async statOrNull(read: () => Promise<number | null>): Promise<number | null> {
    try {
      return await read();
    } catch {
      return null;
    }
  }

  /** The median over the last 5 s, once samples have covered the whole window. */
  private budgetBps(): number | null {
    const fixed = this.host.fixedBudgetBps();
    if (fixed !== null) return fixed;
    const now = this.host.clock.now();
    if (this.budgetSince === null || now - this.budgetSince < MEET_RELAY_TUNING.budgetWindowMs) {
      return null;
    }
    return medianBps(this.budget);
  }

  /**
   * A weak device's direct send budget (#2961): the median over the window of
   * the per-tick sum of its links' own estimates. Each link's estimate only
   * sees that link: one carrying 150–500 kbps estimates about 1 Mbps, so the
   * per-link median held a phone to one link's worth of its uplink (the
   * Galaxy A06 at 0.8–0.95 Mbps, where it sends 4.5 Mbps of RTP to nine).
   * The sum grows as each link's congestion control does, only while its
   * delay and loss stay flat, and drops with them. Null until the budget
   * window is full, like `budgetBps`.
   */
  private uplinkBps(): number | null {
    const fixed = this.host.fixedBudgetBps();
    if (fixed !== null) return fixed;
    if (this.budgetBps() === null) return null;
    return medianBps(this.uplink);
  }

  /** The links' estimates are still warming up (#2961): see `budgetWarmUpMs`. */
  private budgetWarmingUp(): boolean {
    if (this.host.fixedBudgetBps() !== null) return false;
    return (
      this.budgetSince === null ||
      this.host.clock.now() - this.budgetSince < MEET_RELAY_TUNING.budgetWarmUpMs
    );
  }

  /**
   * Whether the budget is a real limit: a fixed budget or the browser's own
   * estimate. The sent-rate fallback only shows what the tab sends now, so
   * holding to it would ratchet the send down and never back up.
   */
  private budgetIsLimit(): boolean {
    if (this.host.fixedBudgetBps() !== null) return true;
    const last = this.budget[this.budget.length - 1];
    return last?.est === true;
  }

  private async viewers(framesMode: boolean): Promise<RelayViewer[]> {
    const hints = this.host.hints();
    const limits = this.host.limits();
    const remotePeers = this.host.peerIds().length;
    const lowData = this.host.lowData();
    const viewers: RelayViewer[] = [];
    this.framesReadyIds = new Set();
    for (const id of this.host.peerIds()) {
      const pc = this.host.pc(id);
      const stored = hints.get(id);
      if (!pc || !stored || stored.pc !== pc) continue;
      let relayed: boolean;
      try {
        relayed = await this.host.stats.pairRelayed(pc);
      } catch {
        relayed = true;
      }
      const cap = this.caps.get(id);
      // Frames mode: a remote without open frame channels stays on direct video.
      const framesReady = !framesMode || (this.frames?.linkOpen(id) ?? false);
      if (framesReady) this.framesReadyIds.add(id);
      viewers.push({
        id,
        view: stored.view,
        cap: cap && cap.pc === pc && framesReady ? cap.ok : null,
        link: { connected: linkConnected(pc), relayed },
        directBps: relayDirectBps(stored.view, {
          remotePeers,
          limits,
          relayed,
          lowData,
          sharing: this.host.sharing(),
        }),
      });
    }
    return viewers;
  }

  private async replan(): Promise<void> {
    if (this.planning) {
      this.planAgain = true;
      return;
    }
    this.planning = true;
    try {
      do {
        this.planAgain = false;
        const framesMode = this.framesMode();
        // A live share is planned as its own stream, on the frames path only (#2639).
        const share = framesMode && this.frames?.sendingKind() === "share";
        const viewers = await this.viewers(framesMode);
        const capped = (this.host.weakDevice?.() ?? false) && this.budgetIsLimit();
        this.allDirectBps = viewers
          .filter((viewer) => viewer.view.on)
          .reduce((sum, viewer) => sum + viewer.directBps, 0);
        // A weak device's audio comes off its budget before any video is planned.
        const audioReserveBps = capped ? this.audio.reserveBps() : 0;
        // A weak device is held to its whole uplink (#2961); others plan on the per-link median.
        const budgetBps = videoBudgetBps(
          capped ? this.uplinkBps() : this.budgetBps(),
          audioReserveBps,
        );
        const next = planRelayTree({
          now: this.host.clock.now(),
          cameraOn: this.host.cameraOn(),
          sharing: this.host.sharing(),
          viewers,
          budgetBps,
          health: this.health,
          relayHoldUntil: this.relayHoldUntil,
          childHoldUntil: this.childHoldUntil,
          previous: this.plan,
          relayBps: framesMode ? this.frames?.sendBitrate() : undefined,
          // A camera on frames may drop to a lower relay rung (#2936); a share keeps its own.
          relayRungs:
            framesMode && !share ? FRAMES_TUNING.relayRungs.map((rung) => rung.bitrate) : undefined,
          // Only a weak device's budget is held to (#2839): see `fitBudget`.
          directFloorBps: capped ? DIRECT_FLOOR_BPS : undefined,
          relaysKeepDirect: framesMode,
          kickInViewers: this.host.kickInViewers?.() ?? undefined,
          share,
        });
        const plannedSendBps = this.fitBudget(viewers, next, framesMode, capped ? budgetBps : null);
        // Static check: release builds skip the summary (only the dev stats beacon reads it).
        if (import.meta.env.DEV || import.meta.env.VITE_WGW_MEET_TUNING === "1")
          this.lastPlanInput = {
            framesMode,
            budgetBps,
            kickIn: this.host.kickInViewers?.() ?? MEET_RELAY_TUNING.kickInViewers,
            relayBps: framesMode ? (this.frames?.sendBitrate() ?? null) : null,
            viewers: viewers.map((viewer) => [
              viewer.id,
              viewer.view.on,
              viewer.cap,
              this.framesReadyIds.has(viewer.id),
              viewer.link.connected,
              Math.round(viewer.directBps),
            ]),
            relays: next.relays.size,
            relayRungBps: next.relays.size > 0 ? (next.relayBps ?? null) : null,
            capped: Object.fromEntries(
              [...this.budgetTiers].filter(([, tier]) => tier !== "full"),
            ) as Record<string, "small" | "off">,
            plannedSendBps: Math.round(plannedSendBps),
            audioReserveBps: Math.round(audioReserveBps),
          };
        this.adopt(next, framesMode);
      } while (this.planAgain);
    } finally {
      this.planning = false;
    }
  }

  /** Send only what changed: plans to relays, `relay-via` to children. */
  private adopt(next: RelayPlan, framesMode: boolean): void {
    const now = this.host.clock.now();
    this.planFrames = framesMode && next.relays.size > 0;
    // The camera encoder runs the rung the plan priced a relay at (#2936). A
    // plan without a tree keeps the rung: frames go on for the tail at that
    // size, not at the main rung a weak device cannot afford (#2959).
    if (this.planFrames) {
      const rung = FRAMES_TUNING.relayRungs.find((step) => step.bitrate === next.relayBps) ?? null;
      this.frames?.setRelayRung(rung === FRAMES_TUNING.relayRungs[0] ? null : rung);
    }
    for (const dropped of next.drops) {
      this.relayHoldUntil.set(dropped, now + MEET_RELAY_TUNING.holdMs);
      this.health.delete(dropped);
    }
    for (const id of [...this.health.keys()]) if (!next.relays.has(id)) this.health.delete(id);
    this.plan = next;
    const hints = this.host.hints();
    for (const relay of new Set([...this.sentPlans.keys(), ...next.relays.keys()])) {
      const kids = Object.create(null) as Record<string, MeetDcView>;
      for (const kid of next.relays.get(relay) ?? []) {
        kids[kid] = hints.get(kid)?.view ?? { on: false };
      }
      // In frames mode `up` is the own stream's bitrate: a share has its own (#2639).
      // The rung the plan priced a relay at (#2936).
      const up = this.planFrames
        ? (next.relayBps ?? this.frames?.sendBitrate() ?? FRAMES_TUNING.mainBitrate)
        : MEET_RELAY_TUNING.upliftBps;
      const sig = JSON.stringify([this.planFrames, kids, up]);
      if (this.sentPlans.get(relay) === sig) continue;
      this.host.send(
        relay,
        meetRelayFrame(
          this.planFrames
            ? { t: "relay-plan", kids, up, c: "frames" }
            : { t: "relay-plan", kids, up },
        ),
      );
      if (next.relays.has(relay)) {
        this.sentPlans.set(relay, sig);
      } else {
        this.sentPlans.delete(relay);
        this.accepted.delete(relay);
      }
    }
    const via = new Map<string, string>();
    for (const [relay, kids] of next.relays) {
      if (!this.accepted.has(relay)) continue;
      for (const kid of kids) via.set(kid, relay);
    }
    for (const kid of new Set([...this.sentVia.keys(), ...via.keys()])) {
      const relay = via.get(kid) ?? null;
      if ((this.sentVia.get(kid) ?? null) === relay) continue;
      this.host.send(kid, meetRelayFrame({ t: "relay-via", relay }));
      if (relay === null) {
        this.sentVia.delete(kid);
        this.viaSentAt.delete(kid);
        // Make before break, undone at once: the child's own hint applies again. No hold:
        // a clean end (camera, share, budget) may plan the child again on the next tick.
        this.acked.delete(kid);
      } else {
        this.sentVia.set(kid, relay);
        this.viaSentAt.set(kid, now);
        if (this.acked.get(kid) !== relay) this.acked.delete(kid);
      }
    }
    // The codec choice hears everyone who gets the frames: relays and their children.
    this.frames?.setTargets(
      this.planFrames ? [...next.relays.keys()] : [],
      this.planFrames ? [...next.relays.keys(), ...[...next.relays.values()].flat()] : [],
    );
    this.refreshIfChanged();
  }

  /**
   * The direct send budget (#2839, `fitPlanBudget`). Only a weak device (a
   * phone) is held to it, so `budgetBps` is null for any other: the budget is
   * the median of the links' own estimates, which on a desktop sits well below
   * what its uplink carries. Returns what the plan sends in total, in bps.
   */
  private fitBudget(
    viewers: readonly RelayViewer[],
    plan: RelayPlan,
    framesMode: boolean,
    budgetBps: number | null,
  ): number {
    const fit = fitPlanBudget({
      viewers,
      plan,
      framesMode,
      budgetBps,
      paused: this.acked,
      relayBps: plan.relayBps ?? (framesMode ? (this.frames?.sendBitrate() ?? 0) : undefined),
      previous: this.budgetTiers,
      warmingUp: this.budgetWarmingUp(),
    });
    this.budgetTiers = fit.tiers;
    return fit.sendBps;
  }

  private refreshIfChanged(): void {
    const tree = this.sendTree();
    const sig = JSON.stringify([
      [...tree.uplift.keys()].sort(),
      [...tree.paused].sort(),
      [...(tree.capped ?? [])].sort(),
    ]);
    if (sig === this.sentTreeSig) return;
    this.sentTreeSig = sig;
    this.host.refreshEncodings();
  }
}
