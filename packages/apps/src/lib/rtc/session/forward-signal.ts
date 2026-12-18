import { chooseSponsor, type SponsorChoice } from "@/lib/rtc/session/forward-anchor";
import { FWD_RECEIVE_PER_S, TokenBucket } from "@/lib/rtc/session/forward-budget";
import { descriptionMatchesFingerprint } from "@/lib/rtc/session/forward-fingerprint";
import {
  fwdSendFrame,
  fwdTooLarge,
  isFwdFrameText,
  isFwdSignalType,
  parseFwdFrame,
  type FwdDeliverFrame,
  type FwdFrame,
  type FwdNackFrame,
} from "@/lib/rtc/session/forward-frame";
import { ForwardRelay } from "@/lib/rtc/session/forward-relay";
import { RELAY_ASK_MS, RELAY_ASK_PHP_MS } from "@/lib/rtc/session/ice-recovery";
import {
  acceptMeshAnswer,
  acceptMeshIce,
  acceptMeshOffer,
  type MeshSdpExchange,
} from "@/lib/rtc/session/mesh-sdp-exchange";
import { RosterWaitQueue } from "@/lib/rtc/session/roster-wait-queue";
import type { RtcPeerDescriptor } from "@/lib/rtc/types";

/** An offer sent through a sponsor waits this long for its answer: the hold plus the #2541 wait. */
export const FWD_ANSWER_WAIT_MS = 5_000;

/** A peer with no open channel waits this long for its anchor's channel before using PHP. */
export const FWD_ANCHOR_WAIT_MS = 6_000;

/**
 * What a mesh declares to turn forwarding on (`createRtcSession({ forward })`).
 * `admit` is the app's admission rule (receiver check 4). `advertise` is read on
 * every join (default true): while false, the join leaves cap `fwd` out and this
 * tab neither forwards nor accepts forwarded frames (Meet: a lobby knocker).
 */
export type ForwardOptions = {
  admit: (peerId: string) => boolean;
  advertise?: () => boolean;
  /** The app's veto on a roster row as anchor or sponsor (Meet: no lobby knocker). */
  eligible?: (peer: RtcPeerDescriptor) => boolean;
};

/** This tab currently advertises cap `fwd` under `options`. */
export function forwardAdvertised(options: ForwardOptions | undefined): boolean {
  return options !== undefined && (options.advertise?.() ?? true);
}

export type ForwardSignalHost = {
  room: string;
  getMyId: () => string | null;
  /** This tab's own certificate fingerprint; without one it neither forwards nor is forwarded to. */
  myFingerprint: () => string | undefined;
  getRoomPeers: () => readonly RtcPeerDescriptor[];
  /** This tab holds an open mesh channel to `id`. */
  open: (id: string) => boolean;
  /** This tab is still bringing a connection to `id` up. */
  connecting: (id: string) => boolean;
  /** The pair's own link is up (connected and its mesh channel open). */
  connected: (id: string) => boolean;
  sendFrame: (id: string, frame: FwdFrame) => boolean;
  peerConnection: (id: string) => RTCPeerConnection | null;
  /** The mesh's own send; the pair is on PHP by then, so it goes over HTTP. */
  sendSignal: (to: string, type: string, payload: unknown) => Promise<void>;
  exchange: () => MeshSdpExchange;
  signalsEnabled: () => boolean;
  kickPoll: () => void;
  /** A forwarded answer cut this pair's relay wait short (#2543). */
  onForwardAnswer?: (peerId: string) => void;
  scheduleTimeout: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  cancelTimeout: (timer: ReturnType<typeof setTimeout>) => void;
  now?: () => number;
  log: (event: string, details?: unknown) => void;
};

type Pending = { via: string; offer: unknown; ice: unknown[] };

type Waiter = { resolve: () => void; timer: ReturnType<typeof setTimeout> };

/**
 * Forwarded signaling for one mesh (#2546, spec `.agents/specs/2546-forwarded-signaling/`).
 *
 * Send: a pair with no link of its own sends offer, answer and ICE through a
 * sponsor (`chooseSponsor`). No answer within `FWD_ANSWER_WAIT_MS`, or a `nack`,
 * resends the offer and its ICE over PHP and keeps the pair there.
 *
 * Receive: a `deliver` applies only when it is for this tab, its sender is on
 * the server roster with cap `fwd` and an `fp`, the app admits that sender, an
 * offer or answer carries exactly that `fp` in every `a=fingerprint`, and it
 * would not replace a connected link. Frames of one sender apply in order.
 *
 * Sponsor: `ForwardRelay`.
 */
export class ForwardSignal {
  private readonly httpOnly = new Set<string>();

  private readonly pending = new Map<string, Pending>();

  private readonly answerTimers = new Map<string, ReturnType<typeof setTimeout>>();

  private readonly waiters = new Map<string, Waiter[]>();

  private readonly chains = new Map<string, Promise<void>>();

  private readonly receiveBuckets = new Map<string, TokenBucket>();

  private readonly relay: ForwardRelay;

  private readonly waiting: RosterWaitQueue<{ sponsor: string; frame: FwdDeliverFrame }>;

  constructor(
    private readonly host: ForwardSignalHost,
    private readonly options: ForwardOptions,
  ) {
    const now = () => this.now();
    this.relay = new ForwardRelay({
      onRoster: (id) => this.rosterPeer(id) !== undefined,
      open: host.open,
      connecting: host.connecting,
      sendFrame: host.sendFrame,
      scheduleTimeout: host.scheduleTimeout,
      cancelTimeout: host.cancelTimeout,
      now,
      log: host.log,
    });
    this.waiting = new RosterWaitQueue({
      scheduleTimeout: host.scheduleTimeout,
      cancelTimeout: host.cancelTimeout,
      kickPoll: host.kickPoll,
      now,
      onExpired: (from, count) =>
        host.log("fwd-rejected", { from, reason: "roster-timeout", frames: count }),
    });
  }

  stop(): void {
    for (const timer of this.answerTimers.values()) this.host.cancelTimeout(timer);
    for (const list of this.waiters.values()) {
      for (const waiter of list) {
        this.host.cancelTimeout(waiter.timer);
        waiter.resolve();
      }
    }
    this.answerTimers.clear();
    this.waiters.clear();
    this.pending.clear();
    this.httpOnly.clear();
    this.chains.clear();
    this.receiveBuckets.clear();
    this.relay.stop();
    this.waiting.clear();
  }

  private now(): number {
    return this.host.now?.() ?? Date.now();
  }

  private rosterPeer(id: string): RtcPeerDescriptor | undefined {
    return this.host.getRoomPeers().find((peer) => peer.id === id);
  }

  /** This tab may forward and be forwarded to: it advertises `fwd` and holds a certificate. */
  private active(): boolean {
    return forwardAdvertised(this.options) && Boolean(this.host.myFingerprint());
  }

  private eligible(id: string): boolean {
    if (id === this.host.getMyId()) return this.active();
    const peer = this.rosterPeer(id);
    if (!peer?.fp || peer.caps?.includes("fwd") !== true) return false;
    return this.options.eligible?.(peer) ?? true;
  }

  private choose(to: string): SponsorChoice {
    const me = this.host.getMyId();
    if (!me) return { kind: "http" };
    return chooseSponsor({
      room: this.host.room,
      me,
      to,
      ids: this.host.getRoomPeers().map((peer) => peer.id),
      eligible: (id) => this.eligible(id),
      open: this.host.open,
      connecting: this.host.connecting,
      connected: this.host.connected,
    });
  }

  /** True while this pair's signaling goes through a sponsor: the poll cadence counts it as linked. */
  carries(remoteId: string): boolean {
    if (this.httpOnly.has(remoteId)) return false;
    return this.pending.has(remoteId) || this.choose(remoteId).kind === "sponsor";
  }

  /** Relay wait (#2543): waiting for a forwarded answer, or carried, or undefined (not ours). */
  relayWaitMs(remoteId: string): number | undefined {
    if (this.answerTimers.has(remoteId)) return FWD_ANSWER_WAIT_MS + RELAY_ASK_PHP_MS;
    return this.carries(remoteId) ? RELAY_ASK_MS : undefined;
  }

  // ---- send ----

  /** Send through a sponsor when this pair may. False: the mesh sends over HTTP. */
  async route(to: string, type: string, payload: unknown): Promise<boolean> {
    if (!isFwdSignalType(type) || this.httpOnly.has(to)) return false;
    let choice = this.choose(to);
    if (choice.kind === "hold") {
      await this.waitForOpen(choice.via);
      if (this.httpOnly.has(to)) return false;
      choice = this.choose(to);
    }
    if (choice.kind !== "sponsor") return false;
    const copy = JSON.parse(JSON.stringify(payload)) as unknown;
    const frame = fwdSendFrame(to, type, copy);
    if (fwdTooLarge(JSON.stringify(frame))) {
      this.host.log("fwd-too-large", { to, type });
      return false;
    }
    if (!this.host.sendFrame(choice.via, frame)) return false;
    if (type === "offer") {
      this.pending.set(to, { via: choice.via, offer: payload, ice: [] });
      this.armAnswerWait(to);
    } else if (type === "ice") {
      this.pending.get(to)?.ice.push(copy);
    }
    return true;
  }

  /** An offer arrived over PHP: this pair answers and continues over PHP. */
  noteHttpOffer(from: string): void {
    this.httpOnly.add(from);
    this.clearAnswerWait(from);
    this.pending.delete(from);
  }

  /** The mesh channel to `id` opened (a hold may go on; the sponsor passes held frames on). */
  onChannelOpen(id: string): void {
    this.relay.onChannelOpen(id);
    const list = this.waiters.get(id) ?? [];
    this.waiters.delete(id);
    for (const waiter of list) {
      this.host.cancelTimeout(waiter.timer);
      waiter.resolve();
    }
  }

  private waitForOpen(id: string): Promise<void> {
    return new Promise((resolve) => {
      const timer = this.host.scheduleTimeout(() => {
        const list = this.waiters.get(id) ?? [];
        this.waiters.set(
          id,
          list.filter((waiter) => waiter.timer !== timer),
        );
        resolve();
      }, FWD_ANCHOR_WAIT_MS);
      const list = this.waiters.get(id) ?? [];
      list.push({ resolve, timer });
      this.waiters.set(id, list);
    });
  }

  private armAnswerWait(to: string): void {
    this.clearAnswerWait(to);
    this.answerTimers.set(
      to,
      this.host.scheduleTimeout(() => {
        this.answerTimers.delete(to);
        void this.fallBack(to, "answer-timeout");
      }, FWD_ANSWER_WAIT_MS),
    );
  }

  private clearAnswerWait(peerId: string): void {
    const timer = this.answerTimers.get(peerId);
    if (timer !== undefined) this.host.cancelTimeout(timer);
    this.answerTimers.delete(peerId);
  }

  /** No answer, or a nack: resend the offer and its ICE over PHP, and stay there. */
  private async fallBack(to: string, reason: string): Promise<void> {
    this.clearAnswerWait(to);
    this.httpOnly.add(to);
    const sent = this.pending.get(to);
    this.pending.delete(to);
    const pc = this.host.peerConnection(to);
    this.host.log("fwd-fallback", { to, reason, ice: sent?.ice.length ?? 0 });
    if (!sent || !pc || pc.signalingState !== "have-local-offer" || !pc.localDescription) return;
    try {
      await this.host.sendSignal(to, "offer", sent.offer ?? pc.localDescription);
      for (const batch of sent.ice) await this.host.sendSignal(to, "ice", batch);
    } catch (error) {
      this.host.log("fwd-fallback-failed", { to, error });
    }
  }

  private onNack(sponsor: string, frame: FwdNackFrame): void {
    const sent = this.pending.get(frame.to);
    this.host.log("fwd-nacked", { sponsor, to: frame.to, reason: frame.reason });
    if (sent && sent.via === sponsor) {
      void this.fallBack(frame.to, `nack-${frame.reason}`);
      return;
    }
    if (this.rosterPeer(frame.to)) this.httpOnly.add(frame.to);
  }

  // ---- receive ----

  /** A message on a mesh channel. True: it was a `fwd` frame (handled or dropped), not the app's. */
  onFrame(remoteId: string, raw: string): boolean {
    if (!isFwdFrameText(raw)) return false;
    const frame = parseFwdFrame(raw);
    if (!frame || !this.rosterPeer(remoteId) || !this.active()) {
      this.host.log("fwd-dropped", { from: remoteId, reason: frame ? "unknown-sponsor" : "parse" });
      return true;
    }
    // Check 0: the receiver's own cap per sponsor channel, before any SDP is looked at.
    if (frame.op === "deliver" && !this.takeReceiveSlot(remoteId)) {
      this.host.log("fwd-dropped", { sponsor: remoteId, reason: "rate" });
      return true;
    }
    if (frame.op === "send") this.relay.handleSend(remoteId, frame);
    else if (frame.op === "nack") this.onNack(remoteId, frame);
    else this.receive(remoteId, frame);
    return true;
  }

  private receive(sponsor: string, frame: FwdDeliverFrame): void {
    const me = this.host.getMyId();
    // Check 1 and 2: for this tab, from someone other than the sponsor and this tab.
    if (!me || frame.to !== me || frame.from === sponsor || frame.from === me) {
      this.host.log("fwd-dropped", { sponsor, reason: "address" });
      return;
    }
    if (this.rosterPeer(frame.from)) {
      this.admit(sponsor, frame);
      return;
    }
    // The sender joined after our last poll: ask the server, never the sponsor.
    const queued = this.waiting.add(frame.from, sponsor, { sponsor, frame });
    if (!queued) this.host.log("fwd-dropped", { sponsor, from: frame.from, reason: "waiting" });
  }

  private takeReceiveSlot(sponsor: string): boolean {
    let bucket = this.receiveBuckets.get(sponsor);
    if (!bucket) {
      bucket = new TokenBucket(FWD_RECEIVE_PER_S, FWD_RECEIVE_PER_S, this.now());
      this.receiveBuckets.set(sponsor, bucket);
    }
    return bucket.take(this.now());
  }

  /** A poll round trip finished. */
  onPollCycle(): void {
    this.waiting.onPollCycle();
  }

  /** The roster changed: waiting senders may now be known; gone peers are forgotten. */
  onRoster(): void {
    const ids = new Set(this.host.getRoomPeers().map((peer) => peer.id));
    for (const items of this.waiting.release(ids)) {
      for (const item of items) this.admit(item.sponsor, item.frame);
    }
    for (const id of [...this.httpOnly]) if (!ids.has(id)) this.httpOnly.delete(id);
    for (const id of [...this.pending.keys()]) {
      if (ids.has(id)) continue;
      this.pending.delete(id);
      this.clearAnswerWait(id);
    }
    for (const id of [...this.receiveBuckets.keys()]) {
      if (!ids.has(id)) this.receiveBuckets.delete(id);
    }
    for (const id of [...this.waiters.keys()]) {
      if (!ids.has(id)) this.onChannelOpen(id);
    }
    this.relay.forgetGone(ids);
  }

  /** Checks 3 to 5 for a sender on the roster, then apply in order (check 6 at apply). */
  private admit(sponsor: string, frame: FwdDeliverFrame): void {
    const { from } = frame;
    const peer = this.rosterPeer(from);
    if (!peer || !this.eligible(from)) {
      this.host.log("fwd-rejected", { from, sponsor, reason: "no-fp" });
      return;
    }
    if (!this.host.signalsEnabled() || !this.options.admit(from)) {
      this.host.log("fwd-rejected", { from, sponsor, reason: "not-admitted" });
      return;
    }
    if (frame.type !== "ice" && !descriptionMatchesFingerprint(frame.payload, peer.fp)) {
      // A sponsor that rewrites the fingerprint could sit in the middle: never apply it,
      // and keep this pair off forwarding.
      this.host.log("fwd-fingerprint-mismatch", { from, sponsor, type: frame.type });
      this.httpOnly.add(from);
      return;
    }
    const previous = this.chains.get(from) ?? Promise.resolve();
    const run = previous.then(() => this.apply(sponsor, peer.name, frame));
    this.chains.set(from, run);
    void run.finally(() => {
      if (this.chains.get(from) === run) this.chains.delete(from);
    });
  }

  /** The same handlers an HTTP poll row uses, unless the frame would take over a live link. */
  private async apply(sponsor: string, name: string, frame: FwdDeliverFrame): Promise<void> {
    const { from } = frame;
    if (frame.to !== this.host.getMyId()) return;
    if (this.host.connected(from)) {
      this.host.log("fwd-rejected", { from, sponsor, reason: "connected", type: frame.type });
      return;
    }
    const exchange = this.host.exchange();
    try {
      if (frame.type === "offer") {
        await acceptMeshOffer(exchange, from, name, frame.payload);
      } else if (frame.type === "answer") {
        const waited = this.answerTimers.has(from);
        this.clearAnswerWait(from);
        this.pending.delete(from);
        if (waited) this.host.onForwardAnswer?.(from);
        await acceptMeshAnswer(exchange, from, frame.payload);
      } else {
        if (!this.host.peerConnection(from)) return;
        await acceptMeshIce(exchange, from, frame.payload);
      }
    } catch (error) {
      this.host.log("fwd-apply-failed", { from, type: frame.type, error });
    }
  }
}
