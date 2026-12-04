import type { MeetDcView } from "@/lib/rtc/session/meet-data-channel";
import { meetRelayFrame, type MeetRelayFrame } from "@/lib/rtc/session/meet-relay-frames";
import { MeetRelayChild } from "@/meet-core/src/meet-relay-child";
import { MeetRelayForward } from "@/meet-core/src/meet-relay-forward";
import { linkConnected, type MeetRelayTreeHost } from "@/meet-core/src/meet-relay-host";
import type { MeetRelayHybrid } from "@/meet-core/src/meet-relay-hybrid";
import {
  EMPTY_RELAY_PLAN,
  MEET_RELAY_TUNING,
  planRelayTree,
  relayHealthBad,
  type RelayHealth,
  type RelayPlan,
  type RelayViewer,
} from "@/meet-core/src/meet-relay-plan";
import { MeetRelaySlots } from "@/meet-core/src/meet-relay-slots";
import type { MeetSendTree } from "@/meet-core/src/meet-send-encoding";
import { hintEncodingForView, hintPeerCount } from "@/meet-core/src/meet-video-hints";
import { effectiveSendProfile } from "@/meet-core/src/meet-video-sender";

export type { MeetRelayTreeHost } from "@/meet-core/src/meet-relay-host";

/** The child role checks for stalls this often. */
const CHILD_TICK_MS = 200;

/** A relay reads forwarded children's keyframe requests this often (#2566). */
const KEY_REQUEST_TICK_MS = 250;

type Cap = { ok: boolean; pc: RTCPeerConnection; fw: boolean; up: number | null };

/** A relay reports its upload in these steps, so a small wobble sends no new `relay-cap`. */
const UP_STEP_BPS = 250_000;

/** Highest `up` a `relay-cap` may carry (`MEET_RELAY_CAP_UP_MAX` in the parser). */
const CAP_UP_MAX = 1_000_000_000;

/**
 * Relay tree runtime (#2562): one object per call, created only when the
 * admin switch is on. It runs three roles at
 * once: sender (plan, uplift, make before break), relay (`MeetRelayForward`)
 * and child (`MeetRelayChild`). Audio is never touched.
 */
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
  /**
   * Relays that took this tab's current plan: a relay reports health only to
   * the sender it relays for. Children hear of a relay only after that, so a
   * relay that serves someone else never gets this sender's children.
   */
  private readonly accepted = new Set<string>();
  /** Children that confirmed relayed frames: their direct link is paused. */
  private readonly acked = new Map<string, string>();
  private budget: { at: number; bps: number }[] = [];
  private budgetSince: number | null = null;
  private timers: unknown[] = [];
  private planning = false;
  /** The send overrides last handed to the encoder, so an unchanged plan applies nothing. */
  private sentTreeSig = "";
  private planAgain = false;

  constructor(private readonly host: MeetRelayTreeHost) {
    this.slots = new MeetRelaySlots({
      pc: (id) => host.pc(id),
      offers: (id) => host.offers(id),
      addRelaySlot: (id) => host.addRelaySlot(id),
      send: (id, frame) => host.send(id, frame),
    });
    this.forward = new MeetRelayForward(host, () => this.syncCaps());
    this.child = new MeetRelayChild(host);
  }

  start(): void {
    if (this.timers.length > 0) return;
    const { clock } = this.host;
    this.timers.push(
      clock.setInterval(() => void this.tick(), MEET_RELAY_TUNING.replanIntervalMs),
      clock.setInterval(() => void this.child.tick(), CHILD_TICK_MS),
      clock.setInterval(() => void this.forward.checkKeyRequests(), KEY_REQUEST_TICK_MS),
    );
    this.syncCaps();
  }

  stop(): void {
    for (const timer of this.timers) this.host.clock.clearInterval(timer);
    this.timers = [];
    this.plan = EMPTY_RELAY_PLAN;
    this.acked.clear();
    this.accepted.clear();
    this.sentTreeSig = "";
    this.forward.stop();
    this.child.stop();
  }

  /** The per-link overrides `applyMeetSendEncodings` applies for this tab as a sender. */
  sendTree(): MeetSendTree {
    const uplift = new Map<string, number>();
    for (const relay of this.plan.relays.keys()) uplift.set(relay, MEET_RELAY_TUNING.upliftBps);
    return { paused: new Set(this.acked.keys()), uplift };
  }

  /** For tests and the e2e. */
  state(): {
    me: string | null;
    relays: Record<string, string[]>;
    forwarded: string[];
    acked: Record<string, string>;
    relayingFor: string | null;
    served: Record<string, { relay: string; swapped: boolean }>;
    hybrid: Record<string, string>;
    hybridStats: ReturnType<MeetRelayHybrid["stats"]>;
  } {
    return {
      me: this.host.myId(),
      relays: Object.fromEntries(this.plan.relays),
      forwarded: [...this.plan.forwarded].sort(),
      acked: Object.fromEntries(this.acked),
      relayingFor: this.forward.relayingFor(),
      served: this.child.served(),
      hybrid: this.forward.hybridModes(),
      hybridStats: this.host.hybrid()?.stats() ?? null,
    };
  }

  /** The Meet data channel to `remoteId` opened (also after a reconnect). */
  channelOpened(remoteId: string): void {
    this.sentCaps.delete(remoteId);
    this.syncCaps();
  }

  peerLeft(remoteId: string): void {
    this.caps.delete(remoteId);
    this.sentCaps.delete(remoteId);
    this.health.delete(remoteId);
    this.accepted.delete(remoteId);
    this.acked.delete(remoteId);
    this.sentPlans.delete(remoteId);
    this.sentVia.delete(remoteId);
    for (const [kid, relay] of [...this.acked]) if (relay === remoteId) this.acked.delete(kid);
    this.forward.peerLeft(remoteId);
    this.child.peerLeft(remoteId);
    this.refreshIfChanged();
    this.replanSoon();
  }

  handleFrame(from: string, frame: MeetRelayFrame, pc: RTCPeerConnection): void {
    switch (frame.t) {
      case "relay-cap":
        this.caps.set(from, { ok: frame.ok, pc, fw: frame.fw === true, up: frame.up ?? null });
        this.slots.capReceived(from, pc);
        break;
      case "relay-slot":
        this.slots.slotNamed(from, frame.mid, pc);
        return;
      case "relay-plan":
        this.forward.onPlan(from, frame.kids, frame.fw ?? []);
        return;
      case "relay-via":
        this.child.onVia(from, frame.relay);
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
        if (frame.sender === this.forward.relayingFor()) this.forward.onChildDirect(from);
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
    await this.replan();
    await this.forward.tick();
  }

  /**
   * `relay-cap` to every remote whose value or connection changed. A tab that
   * may relay also says whether it can forward unchanged (#2566) and its
   * measured upload, in steps of 250 kbps.
   */
  private syncCaps(): void {
    const relayingFor = this.forward.relayingFor();
    const mayRelay = this.host.mayRelay() && !this.host.lowData() && !this.host.sharing();
    const fw = mayRelay && this.host.hybrid() !== null;
    const measured = mayRelay ? this.budgetBps() : null;
    // Clamped: a value the parser rejects would drop the whole cap, `ok` included.
    const up =
      measured === null
        ? null
        : Math.min(CAP_UP_MAX, Math.max(0, Math.floor(measured / UP_STEP_BPS) * UP_STEP_BPS));
    for (const id of this.host.peerIds()) {
      const pc = this.host.pc(id);
      if (!pc) continue;
      const ok = mayRelay && (relayingFor === null || relayingFor === id);
      // `fw` and `up` go out only with `ok`: compare what is sent, not what was measured.
      const sendFw = ok && fw;
      const sendUp = ok ? up : null;
      const sent = this.sentCaps.get(id);
      if (sent && sent.pc === pc && sent.ok === ok && sent.fw === sendFw && sent.up === sendUp) {
        continue;
      }
      const frame: { t: "relay-cap"; ok: boolean; fw?: boolean; up?: number } = {
        t: "relay-cap",
        ok,
      };
      if (ok) {
        frame.fw = fw;
        if (up !== null) frame.up = up;
      }
      this.host.send(id, meetRelayFrame(frame));
      this.sentCaps.set(id, { ok, pc, fw: sendFw, up: sendUp });
      this.slots.capSent(id);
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
    for (const id of this.host.peerIds()) {
      const pc = this.host.pc(id);
      if (!linkConnected(pc)) continue;
      let bps: number | null = null;
      try {
        bps = await this.host.stats.outgoingBitrate(pc as RTCPeerConnection);
      } catch {
        bps = null;
      }
      if (bps === null) continue;
      this.budget.push({ at: now, bps });
      sampled = true;
    }
    if (sampled && this.budgetSince === null) this.budgetSince = now;
    this.budget = this.budget.filter(
      (sample) => now - sample.at <= MEET_RELAY_TUNING.budgetWindowMs,
    );
    // One tick without a sample keeps the window; it starts over only once it is empty.
    if (this.budget.length === 0) this.budgetSince = null;
  }

  /** The median over the last 5 s, once samples have covered the whole window. */
  private budgetBps(): number | null {
    const fixed = this.host.fixedBudgetBps();
    if (fixed !== null) return fixed;
    const now = this.host.clock.now();
    if (this.budgetSince === null || now - this.budgetSince < MEET_RELAY_TUNING.budgetWindowMs) {
      return null;
    }
    const values = this.budget.map((sample) => sample.bps).sort((a, b) => a - b);
    if (values.length === 0) return null;
    const mid = Math.floor(values.length / 2);
    return values.length % 2
      ? (values[mid] as number)
      : ((values[mid - 1] as number) + (values[mid] as number)) / 2;
  }

  private async viewers(): Promise<RelayViewer[]> {
    const hints = this.host.hints();
    const limits = this.host.limits();
    const remotePeers = this.host.peerIds().length;
    const lowData = this.host.lowData();
    const viewers: RelayViewer[] = [];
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
      viewers.push({
        id,
        view: stored.view,
        cap: cap && cap.pc === pc ? cap.ok : null,
        link: { connected: linkConnected(pc), relayed },
        directBps: directBps(stored.view, { remotePeers, limits, relayed, lowData }),
        forward: cap?.pc === pc && cap.ok && cap.fw,
        upBps: cap?.pc === pc && cap.ok ? cap.up : null,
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
        const viewers = await this.viewers();
        const next = planRelayTree({
          now: this.host.clock.now(),
          cameraOn: this.host.cameraOn(),
          sharing: this.host.sharing(),
          viewers,
          budgetBps: this.budgetBps(),
          health: this.health,
          relayHoldUntil: this.relayHoldUntil,
          childHoldUntil: this.childHoldUntil,
          previous: this.plan,
        });
        this.adopt(next);
      } while (this.planAgain);
    } finally {
      this.planning = false;
    }
  }

  /** Send only what changed: plans to relays, `relay-via` to children. */
  private adopt(next: RelayPlan): void {
    const now = this.host.clock.now();
    for (const dropped of next.drops) {
      this.relayHoldUntil.set(dropped, now + MEET_RELAY_TUNING.holdMs);
      this.health.delete(dropped);
    }
    for (const id of [...this.health.keys()]) if (!next.relays.has(id)) this.health.delete(id);
    this.plan = next;
    const hints = this.host.hints();
    for (const relay of new Set([...this.sentPlans.keys(), ...next.relays.keys()])) {
      const kids = Object.create(null) as Record<string, MeetDcView>;
      const fw: string[] = [];
      for (const kid of next.relays.get(relay) ?? []) {
        kids[kid] = hints.get(kid)?.view ?? { on: false };
        if (next.forwarded.has(kid)) fw.push(kid);
      }
      const sig = JSON.stringify([kids, fw]);
      if (this.sentPlans.get(relay) === sig) continue;
      const plan: Extract<MeetRelayFrame, { t: "relay-plan" }> = {
        t: "relay-plan",
        kids,
        up: MEET_RELAY_TUNING.upliftBps,
      };
      // Only a plan that forwards names it, so an older relay sees the #2562 frame.
      if (fw.length > 0) plan.fw = fw;
      this.host.send(relay, meetRelayFrame(plan));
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
        // Make before break, undone at once: the child's own hint applies again. No hold:
        // a clean end (camera, share, budget) may plan the child again on the next tick.
        this.acked.delete(kid);
      } else {
        this.sentVia.set(kid, relay);
        if (this.acked.get(kid) !== relay) this.acked.delete(kid);
      }
    }
    this.refreshIfChanged();
  }

  private refreshIfChanged(): void {
    const tree = this.sendTree();
    const sig = JSON.stringify([[...tree.uplift.keys()].sort(), [...tree.paused].sort()]);
    if (sig === this.sentTreeSig) return;
    this.sentTreeSig = sig;
    this.host.refreshEncodings();
  }
}

/** What a viewer's direct link sends today: its hint within today's ceiling. */
function directBps(
  view: MeetDcView,
  call: {
    remotePeers: number;
    limits: ReturnType<MeetRelayTreeHost["limits"]>;
    relayed: boolean;
    lowData: boolean;
  },
): number {
  const profile = effectiveSendProfile({
    remotePeers: hintPeerCount(view, call.remotePeers),
    limits: call.limits,
    relayed: call.relayed,
    lowData: call.lowData,
  });
  const encoding = hintEncodingForView(view, profile);
  return encoding === "paused" ? 0 : encoding.maxBitrate;
}
