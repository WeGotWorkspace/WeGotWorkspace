import { descriptionMatchesFingerprint } from "@/lib/rtc/session/forward-fingerprint";
import {
  isRtcSignalType,
  RTC_SIGNAL_ENVELOPE_KIND,
  rtcSignalTooLarge,
  type RtcSignalEnvelope,
} from "@/lib/rtc/session/peer-link-signal-envelope";
import {
  acceptMeshAnswer,
  acceptMeshIce,
  acceptMeshOffer,
  type MeshSdpExchange,
} from "@/lib/rtc/session/mesh-sdp-exchange";
import type { MeshSurface } from "@/lib/rtc/session/mesh-connectivity";
import { RELAY_ASK_MS, RELAY_ASK_PHP_MS } from "@/lib/rtc/session/ice-recovery";
import type { PrincipalLinkRegistry } from "@/lib/rtc/session/principal-link-registry";
import type { RtcPeerDescriptor, SignalingChannel } from "@/lib/rtc/types";

/** No answer over the link within this: the offer and its ICE go again over PHP. */
export const PEER_LINK_ANSWER_WAIT_MS = 2_500;

/** A frame whose sender is not on this mesh's roster yet waits this long for a poll. */
export const PEER_LINK_ROSTER_WAIT_MS = 6_000;

/** Waiting frames pull a poll forward at most this often (and once per poll cycle). */
export const PEER_LINK_KICK_MIN_MS = 1_000;

/** Per link: at most this many unknown senders, and this many frames, wait at once. */
export const PEER_LINK_MAX_WAITING_SENDERS = 2;
export const PEER_LINK_MAX_WAITING_FRAMES = 16;

/**
 * What an app declares to turn the shared piece on (`createRtcSession`).
 * `admit` is the app's admission rule (receiver check 4): Meet passes its lobby
 * gate. False drops every frame from that peer.
 */
export type PeerLinksOptions = {
  admit: (peerId: string) => boolean;
};

/** The presence links this tab holds (`PrincipalLinkRegistry`), as the port needs them. */
export type PeerLinkTransport = Pick<
  PrincipalLinkRegistry,
  "sendSignal" | "hasSignalLink" | "subscribeSignal" | "claimSignalPeer"
>;

/** The mesh this port serves: its surface, plus the SDP handlers and its signal gate. */
export type PeerLinkSignalHost = Pick<
  MeshSurface,
  | "options"
  | "scheduleTimeout"
  | "cancelTimeout"
  | "getMyId"
  | "getRoomPeers"
  | "peerConnection"
  | "sendSignal"
  | "kickPoll"
  | "log"
> & {
  exchange: () => MeshSdpExchange;
  signalsEnabled: () => boolean;
  /** A link answer cut this pair's relay wait short (#2543). */
  onLinkAnswer?: (peerId: string) => void;
  now?: () => number;
};

type Waiting = {
  username: string;
  linkId: string;
  items: RtcSignalEnvelope[];
  /** The link each queued frame arrived on, parallel to `items`. */
  frameLinks: string[];
  timer: ReturnType<typeof setTimeout>;
};

/**
 * Offer, answer and ICE of one mesh over the Team presence links (spec
 * `.agents/specs/2540-peer-link-signaling`).
 *
 * Send: a pair goes over a link when the roster row of `to` names a user this
 * tab holds an open link to; otherwise, or once the pair is on PHP, the mesh
 * sends over HTTP. An offer without an answer in `PEER_LINK_ANSWER_WAIT_MS`
 * goes again over PHP with its ICE, and the pair stays there. An offer that
 * arrives over PHP moves the pair to PHP.
 *
 * Receive: a frame applies only when it is for this tab's peer, its sender is
 * on the server roster under the same account the link belongs to, and the
 * app admits that peer. Frames of one sender apply in order.
 */
export class PeerLinkSignal {
  /** Pairs that signal over PHP for the rest of the call. */
  private readonly httpOnly = new Set<string>();

  /** ICE sent over the link since the last offer, per pair, for the fallback. */
  private readonly sentIce = new Map<string, unknown[]>();

  /** The offer payload sent over the link, per pair: the fallback resends exactly it. */
  private readonly sentOffer = new Map<string, unknown>();

  private readonly answerTimers = new Map<string, ReturnType<typeof setTimeout>>();

  /** Frames from senders not on the roster yet. */
  private readonly waiting = new Map<string, Waiting>();

  private readonly chains = new Map<string, Promise<void>>();

  private lastKickAt = Number.NEGATIVE_INFINITY;

  private kickedThisCycle = false;

  private unsubscribe: (() => void) | null = null;

  /** This tab answers for its peer id, so a presence leader forwards to a follower window. */
  private releaseClaim: (() => void) | null = null;

  private claimedId: string | null = null;

  private readonly links: PeerLinkTransport;

  private readonly admitPeer: (peerId: string) => boolean;

  private readonly channel: SignalingChannel;

  private readonly room: string;

  constructor(
    private readonly host: PeerLinkSignalHost,
    peerLinks: PeerLinksOptions & { links: PeerLinkTransport },
  ) {
    this.links = peerLinks.links;
    this.admitPeer = peerLinks.admit;
    this.channel = host.options.channel;
    this.room = host.options.room;
  }

  start(): void {
    this.unsubscribe ??= this.links.subscribeSignal(
      this.channel,
      this.room,
      (username, linkId, envelope) => this.receive(username, linkId, envelope),
    );
    const myId = this.host.getMyId();
    if (myId && myId !== this.claimedId) {
      this.releaseClaim?.();
      this.claimedId = myId;
      this.releaseClaim = this.links.claimSignalPeer(this.channel, this.room, myId);
    }
  }

  stop(): void {
    this.unsubscribe?.();
    this.unsubscribe = null;
    this.releaseClaim?.();
    this.releaseClaim = null;
    this.claimedId = null;
    for (const timer of this.answerTimers.values()) this.host.cancelTimeout(timer);
    for (const entry of this.waiting.values()) this.host.cancelTimeout(entry.timer);
    this.answerTimers.clear();
    this.waiting.clear();
    this.sentIce.clear();
    this.sentOffer.clear();
    this.httpOnly.clear();
    this.chains.clear();
  }

  private now(): number {
    return this.host.now?.() ?? Date.now();
  }

  private rosterPeer(peerId: string): RtcPeerDescriptor | undefined {
    return this.host.getRoomPeers().find((peer) => peer.id === peerId);
  }

  /** True while this pair's signaling rides a link: the poll cadence counts it as linked. */
  carries(remoteId: string): boolean {
    if (this.httpOnly.has(remoteId)) return false;
    const user = this.rosterPeer(remoteId)?.user;
    return user !== undefined && user !== "" && this.links.hasSignalLink(user);
  }

  /**
   * Relay wait for this pair (#2543). On a link: the short wait. Waiting for a
   * link answer: the answer wait plus the PHP wait, in case it falls back. Over
   * PHP (no link, guest, fallback): the long wait.
   */
  relayWaitMs(remoteId: string): number {
    if (this.answerTimers.has(remoteId)) return PEER_LINK_ANSWER_WAIT_MS + RELAY_ASK_PHP_MS;
    return this.carries(remoteId) ? RELAY_ASK_MS : RELAY_ASK_PHP_MS;
  }

  // ---- send ----

  /** Send over a link when this pair may. False: the mesh sends over HTTP. */
  trySend(to: string, type: string, payload: unknown): boolean {
    if (!isRtcSignalType(type) || this.httpOnly.has(to)) return false;
    const from = this.host.getMyId();
    const user = this.rosterPeer(to)?.user;
    if (!from || !user) return false;
    const envelope: RtcSignalEnvelope = {
      v: 1,
      kind: RTC_SIGNAL_ENVELOPE_KIND,
      channel: this.channel,
      room: this.room,
      from,
      to,
      type,
      payload: JSON.parse(JSON.stringify(payload)) as unknown,
    };
    if (rtcSignalTooLarge(JSON.stringify(envelope))) {
      this.host.log("peer-link-signal-too-large", { to, type });
      return false;
    }
    // Every tab of that user gets it; only the tab whose peer id is `to` applies it.
    if (this.links.sendSignal(user, envelope) === 0) return false;
    if (type === "offer") {
      this.sentIce.set(to, []);
      this.sentOffer.set(to, payload);
      this.armAnswerWait(to);
    } else if (type === "ice") {
      this.sentIce.get(to)?.push(envelope.payload);
    }
    return true;
  }

  /** An offer arrived over PHP: this pair answers and continues over PHP. */
  noteHttpOffer(from: string): void {
    if (!this.httpOnly.has(from)) this.host.log("peer-link-signal-http-offer", { from });
    this.httpOnly.add(from);
    this.clearAnswerWait(from);
  }

  private armAnswerWait(to: string): void {
    this.clearAnswerWait(to);
    this.answerTimers.set(
      to,
      this.host.scheduleTimeout(() => {
        this.answerTimers.delete(to);
        void this.fallBack(to);
      }, PEER_LINK_ANSWER_WAIT_MS),
    );
  }

  private clearAnswerWait(peerId: string): void {
    const timer = this.answerTimers.get(peerId);
    if (timer !== undefined) this.host.cancelTimeout(timer);
    this.answerTimers.delete(peerId);
  }

  /** No answer over the link: resend the offer and its ICE over PHP, and stay there. */
  private async fallBack(to: string): Promise<void> {
    const ice = this.sentIce.get(to) ?? [];
    this.sentIce.delete(to);
    const offer = this.sentOffer.get(to);
    this.sentOffer.delete(to);
    const pc = this.host.peerConnection(to);
    if (!pc || pc.signalingState !== "have-local-offer" || !pc.localDescription) return;
    this.httpOnly.add(to);
    this.host.log("peer-link-signal-fallback", { to, ice: ice.length });
    try {
      await this.host.sendSignal(to, "offer", offer ?? pc.localDescription);
      for (const batch of ice) await this.host.sendSignal(to, "ice", batch);
    } catch (error) {
      this.host.log("peer-link-signal-fallback-failed", { to, error });
    }
  }

  // ---- receive ----

  private receive(username: string, linkId: string, envelope: RtcSignalEnvelope): void {
    // Check 1: room is ours (the registry keys on it); `to` is this tab's peer.
    if (envelope.room !== this.room || envelope.to !== this.host.getMyId()) return;
    const { from } = envelope;
    const queued = this.waiting.get(from);
    if (queued) {
      if (queued.username !== username) {
        this.reject(from, "user-mismatch");
        return;
      }
      if (this.waitingFrames(linkId) >= PEER_LINK_MAX_WAITING_FRAMES) {
        this.host.log("peer-link-signal-dropped", { from, reason: "waiting-frames" });
        return;
      }
      queued.items.push(envelope);
      queued.frameLinks.push(linkId);
      this.requestRoster();
      return;
    }
    if (this.rosterPeer(from)) {
      this.admit(from, username, [envelope]);
      return;
    }
    // Check 2: the sender joined after our last poll. Ask the server, never the sender.
    if (this.waitingSenders(linkId) >= PEER_LINK_MAX_WAITING_SENDERS) {
      this.host.log("peer-link-signal-dropped", { from, reason: "waiting-senders" });
      return;
    }
    if (this.waitingFrames(linkId) >= PEER_LINK_MAX_WAITING_FRAMES) {
      this.host.log("peer-link-signal-dropped", { from, reason: "waiting-frames" });
      return;
    }
    const timer = this.host.scheduleTimeout(() => {
      if (this.waiting.get(from)?.timer === timer) this.reject(from, "roster-timeout");
    }, PEER_LINK_ROSTER_WAIT_MS);
    this.waiting.set(from, { username, linkId, items: [envelope], frameLinks: [linkId], timer });
    this.requestRoster();
  }

  private waitingSenders(linkId: string): number {
    let count = 0;
    for (const entry of this.waiting.values()) if (entry.linkId === linkId) count += 1;
    return count;
  }

  private waitingFrames(linkId: string): number {
    let count = 0;
    for (const entry of this.waiting.values()) {
      for (const id of entry.frameLinks) if (id === linkId) count += 1;
    }
    return count;
  }

  /** Pull the next regular poll forward: once per poll cycle, never faster than once a second. */
  private requestRoster(): void {
    const now = this.now();
    if (this.kickedThisCycle || now - this.lastKickAt < PEER_LINK_KICK_MIN_MS) return;
    this.kickedThisCycle = true;
    this.lastKickAt = now;
    this.host.kickPoll();
  }

  /** A poll round trip finished (with or without a roster change). */
  onPollCycle(): void {
    this.kickedThisCycle = false;
  }

  /** The roster changed: waiting senders may now be known; gone peers are forgotten. */
  onRoster(): void {
    const ids = new Set(this.host.getRoomPeers().map((peer) => peer.id));
    for (const [from, entry] of [...this.waiting]) {
      if (!ids.has(from)) continue;
      this.host.cancelTimeout(entry.timer);
      this.waiting.delete(from);
      this.admit(from, entry.username, entry.items);
    }
    for (const id of [...this.httpOnly]) if (!ids.has(id)) this.httpOnly.delete(id);
    for (const id of [...this.sentIce.keys()]) if (!ids.has(id)) this.sentIce.delete(id);
    for (const id of [...this.sentOffer.keys()]) if (!ids.has(id)) this.sentOffer.delete(id);
    for (const id of [...this.answerTimers.keys()]) if (!ids.has(id)) this.clearAnswerWait(id);
  }

  /** Checks 3 and 4 for a sender on the roster, then apply in order. */
  private admit(from: string, username: string, items: RtcSignalEnvelope[]): void {
    const peer = this.rosterPeer(from);
    if (!peer) return;
    if (peer.user !== username) {
      this.host.log("peer-link-signal-rejected", { from, reason: "user-mismatch" });
      return;
    }
    if (!this.host.signalsEnabled() || !this.admitPeer(from)) {
      this.host.log("peer-link-signal-rejected", { from, reason: "not-admitted" });
      return;
    }
    // #2546 check 5: when the sender's row carries an `fp`, every offer and answer must hold it.
    const forged = items.some(
      (item) =>
        item.type !== "ice" && peer.fp && !descriptionMatchesFingerprint(item.payload, peer.fp),
    );
    if (forged) {
      this.host.log("peer-link-signal-rejected", { from, reason: "fingerprint-mismatch" });
      return;
    }
    const previous = this.chains.get(from) ?? Promise.resolve();
    const run = previous.then(async () => {
      for (const item of items) await this.apply(from, peer.name, item);
    });
    this.chains.set(from, run);
    void run.finally(() => {
      if (this.chains.get(from) === run) this.chains.delete(from);
    });
  }

  /** The same handlers an HTTP poll row uses. */
  private async apply(from: string, name: string, item: RtcSignalEnvelope): Promise<void> {
    if (item.to !== this.host.getMyId()) return;
    const exchange = this.host.exchange();
    try {
      if (item.type === "offer") {
        await acceptMeshOffer(exchange, from, name, item.payload);
      } else if (item.type === "answer") {
        this.clearAnswerWait(from);
        this.sentIce.delete(from);
        this.sentOffer.delete(from);
        if (this.relayWaitMs(from) === RELAY_ASK_MS) this.host.onLinkAnswer?.(from);
        await acceptMeshAnswer(exchange, from, item.payload);
      } else {
        await acceptMeshIce(exchange, from, item.payload);
      }
    } catch (error) {
      this.host.log("peer-link-signal-apply-failed", { from, type: item.type, error });
    }
  }

  private reject(from: string, reason: string): void {
    const entry = this.waiting.get(from);
    if (entry) this.host.cancelTimeout(entry.timer);
    this.waiting.delete(from);
    this.host.log("peer-link-signal-rejected", { from, reason, frames: entry?.items.length ?? 1 });
  }
}
