import type { CollabReuseEnvelope } from "@/lib/rtc/session/collab-reuse-envelope";
import { rtcLog } from "@/lib/rtc/log";
import type { RtcSignalEnvelope } from "@/lib/rtc/session/peer-link-signal-envelope";
import type { SignalingChannel } from "@/lib/rtc/types";

export type PrincipalLinkSend = (payload: unknown, bytes?: Uint8Array) => void;

export type PrincipalLink = {
  username: string;
  principalPeerId: string;
  send: PrincipalLinkSend;
};

export type PrincipalCollabReuseListener = (
  fromUsername: string,
  fromPrincipalPeerId: string,
  envelope: CollabReuseEnvelope,
) => void | Promise<void>;

/**
 * An `rtc-signal` frame from a presence link. `fromUsername` is the presence
 * roster's `user` for the link (server-derived), never a value from the frame.
 */
export type PrincipalRtcSignalListener = (
  fromUsername: string,
  fromPrincipalPeerId: string,
  envelope: RtcSignalEnvelope,
) => void;

/** A receiver applies at most this many `rtc-signal` frames per second per link. */
export const RTC_SIGNAL_MAX_PER_SECOND = 100;

/**
 * Follower window (#2544): the presence leader's links, reached over the tab
 * channel. `hasLink` answers from the leader's relayed roster; `send` hands
 * the frame to the leader and returns how many links it expects to use.
 */
export type PrincipalSignalRelay = {
  hasLink: (username: string) => boolean;
  send: (username: string, envelope: RtcSignalEnvelope) => number;
};

/** A Meet (or other mesh) peer id this tab answers for, so a leader can forward its frames. */
export type PrincipalSignalClaim = { channel: SignalingChannel; room: string; peerId: string };

export type PrincipalLinkOpenListener = (username: string, principalPeerId: string) => void;

/**
 * Suite-level map of live principal-room data channels, keyed by Sabre username
 * (a user may have several tabs → several links). Collab sessions consult this
 * before dialing a fresh ICE association.
 */
/** Default wait for the suite principal mesh to finish signaling join before collab dials. */
export const PRINCIPAL_JOIN_WAIT_MS = 8000;

/** One principal wake per user in this window, so a user without a principal link cannot loop. */
export const PRINCIPAL_WAKE_COOLDOWN_MS = 5_000;

export class PrincipalLinkRegistry {
  private readonly links = new Map<string, PrincipalLink>();

  private readonly listeners = new Set<PrincipalCollabReuseListener>();

  private readonly linkListeners = new Set<() => void>();

  private readonly linkOpenListeners = new Set<PrincipalLinkOpenListener>();

  private readonly sendFailedListeners = new Set<(principalPeerId: string) => void>();

  private connectingUsernames = new Set<string>();

  private principalJoinAttempted = false;

  private readonly principalJoinWaiters = new Set<() => void>();

  private principalPoller: (() => void) | null = null;

  private readonly principalWokenAt = new Map<string, number>();

  private readonly signalListeners = new Map<string, Set<PrincipalRtcSignalListener>>();

  /** Per link: the current one-second window and how many frames it let through. */
  private readonly signalWindows = new Map<string, { start: number; count: number }>();

  private signalRelay: PrincipalSignalRelay | null = null;

  /** Leader window: every admitted inbound frame, so followers get theirs. */
  private signalForward: PrincipalRtcSignalListener | null = null;

  /** Peer ids of meshes in this tab, with a count per key (a mesh may restart). */
  private readonly signalClaims = new Map<string, PrincipalSignalClaim & { count: number }>();

  private readonly claimListeners = new Set<() => void>();

  registerLink(link: PrincipalLink): void {
    const wasLive = this.links.has(link.principalPeerId);
    this.links.set(link.principalPeerId, link);
    if (!wasLive) this.notifyLinkOpen(link.username, link.principalPeerId);
  }

  unregisterLink(principalPeerId: string): void {
    this.signalWindows.delete(principalPeerId);
    if (!this.links.delete(principalPeerId)) return;
    this.notifyLinks();
  }

  /** Drop links whose principal peer id is not in `liveIds` (DC closed / roster gone). */
  retain(liveIds: ReadonlySet<string>): void {
    let changed = false;
    for (const id of [...this.links.keys()]) {
      if (liveIds.has(id)) continue;
      this.links.delete(id);
      this.signalWindows.delete(id);
      changed = true;
    }
    if (changed) this.notifyLinks();
  }

  linksForUsername(username: string): PrincipalLink[] {
    if (!username) return [];
    const matches: PrincipalLink[] = [];
    for (const link of this.links.values()) {
      if (link.username === username) matches.push(link);
    }
    return matches;
  }

  getLink(principalPeerId: string): PrincipalLink | null {
    return this.links.get(principalPeerId) ?? null;
  }

  hasOpenLink(username: string): boolean {
    return this.linksForUsername(username).length > 0;
  }

  /** Principal mesh is dialing this username but the data channel is not open yet. */
  isConnectingTo(username: string): boolean {
    return username !== "" && this.connectingUsernames.has(username);
  }

  /** Updated by the presence session on every roster / DC topology change. */
  setConnectingUsernames(usernames: ReadonlySet<string>): void {
    this.connectingUsernames = new Set(usernames);
  }

  sendToUsername(username: string, payload: unknown, bytes?: Uint8Array): number {
    const links = this.linksForUsername(username);
    for (const link of links) link.send(payload, bytes);
    return links.length;
  }

  /** An open link to this user here, or through the presence leader in a follower window. */
  hasSignalLink(username: string): boolean {
    if (this.hasOpenLink(username)) return true;
    return username !== "" && (this.signalRelay?.hasLink(username) ?? false);
  }

  /** Send an `rtc-signal` frame on this tab's links, or through the leader. 0: use HTTP. */
  sendSignal(username: string, envelope: RtcSignalEnvelope): number {
    const sent = this.sendToUsername(username, envelope);
    if (sent > 0 || !username) return sent;
    return this.signalRelay?.send(username, envelope) ?? 0;
  }

  /** Follower window: how `sendSignal` and `hasSignalLink` reach the leader. Null as leader. */
  setSignalRelay(relay: PrincipalSignalRelay | null): void {
    this.signalRelay = relay;
  }

  /** Leader window: gets every inbound frame after the rate limit (null as follower). */
  setSignalForward(forward: PrincipalRtcSignalListener | null): void {
    this.signalForward = forward;
  }

  /**
   * A mesh in this tab answers for `peerId`. A follower window tells the leader,
   * which then forwards that peer's frames here. Returns the release.
   */
  claimSignalPeer(channel: SignalingChannel, room: string, peerId: string): () => void {
    const key = `${signalKey(channel, room)}\0${peerId}`;
    const existing = this.signalClaims.get(key);
    if (existing) existing.count += 1;
    else this.signalClaims.set(key, { channel, room, peerId, count: 1 });
    this.notifyClaims();
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const entry = this.signalClaims.get(key);
      if (!entry) return;
      entry.count -= 1;
      if (entry.count > 0) return;
      this.signalClaims.delete(key);
      this.notifyClaims();
    };
  }

  signalPeerClaims(): PrincipalSignalClaim[] {
    return [...this.signalClaims.values()].map(({ channel, room, peerId }) => ({
      channel,
      room,
      peerId,
    }));
  }

  /** Fires when this tab's claimed peer ids change. */
  subscribeSignalClaims(listener: () => void): () => void {
    this.claimListeners.add(listener);
    return () => {
      this.claimListeners.delete(listener);
    };
  }

  private notifyClaims(): void {
    for (const listener of this.claimListeners) listener();
  }

  sendToPrincipalPeer(principalPeerId: string, payload: unknown, bytes?: Uint8Array): boolean {
    const link = this.links.get(principalPeerId);
    if (!link) return false;
    link.send(payload, bytes);
    return true;
  }

  receive(
    fromUsername: string,
    fromPrincipalPeerId: string,
    envelope: CollabReuseEnvelope,
  ): void | Promise<void> {
    const pending: Promise<void>[] = [];
    for (const listener of this.listeners) {
      const result = listener(fromUsername, fromPrincipalPeerId, envelope);
      if (result) pending.push(result);
    }
    if (pending.length === 0) return;
    return Promise.all(pending).then(() => undefined);
  }

  /**
   * Hand an `rtc-signal` frame to the mesh of its `(channel, room)`. Beyond
   * `RTC_SIGNAL_MAX_PER_SECOND` frames per link in one second, frames are
   * dropped (the first drop of a window is logged).
   */
  receiveSignal(
    fromUsername: string,
    fromPrincipalPeerId: string,
    envelope: RtcSignalEnvelope,
    now = Date.now(),
  ): void {
    if (!this.takeSignalSlot(fromPrincipalPeerId, envelope, now)) return;
    const listeners = this.signalListeners.get(signalKey(envelope.channel, envelope.room));
    for (const listener of listeners ?? []) listener(fromUsername, fromPrincipalPeerId, envelope);
    this.signalForward?.(fromUsername, fromPrincipalPeerId, envelope);
  }

  subscribeSignal(
    channel: SignalingChannel,
    room: string,
    listener: PrincipalRtcSignalListener,
  ): () => void {
    const key = signalKey(channel, room);
    const listeners = this.signalListeners.get(key) ?? new Set();
    listeners.add(listener);
    this.signalListeners.set(key, listeners);
    return () => {
      listeners.delete(listener);
      if (listeners.size === 0 && this.signalListeners.get(key) === listeners) {
        this.signalListeners.delete(key);
      }
    };
  }

  private takeSignalSlot(linkId: string, envelope: RtcSignalEnvelope, now: number): boolean {
    let window = this.signalWindows.get(linkId);
    if (!window || now - window.start >= 1_000) {
      window = { start: now, count: 0 };
      this.signalWindows.set(linkId, window);
    }
    window.count += 1;
    if (window.count <= RTC_SIGNAL_MAX_PER_SECOND) return true;
    if (window.count === RTC_SIGNAL_MAX_PER_SECOND + 1) {
      rtcLog({ channel: envelope.channel, peerId: null }, "peer-link-signal-dropped", {
        reason: "rate",
        link: linkId,
      });
    }
    return false;
  }

  subscribe(listener: PrincipalCollabReuseListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** Fires when a live principal link is dropped (DC close / leave). */
  subscribeLinks(listener: () => void): () => void {
    this.linkListeners.add(listener);
    return () => {
      this.linkListeners.delete(listener);
    };
  }

  /** A principal data-channel send failed. Collab marks the attached peers for resync. */
  markSendFailed(principalPeerId: string): void {
    for (const listener of this.sendFailedListeners) listener(principalPeerId);
  }

  subscribeSendFailed(listener: (principalPeerId: string) => void): () => void {
    this.sendFailedListeners.add(listener);
    return () => {
      this.sendFailedListeners.delete(listener);
    };
  }

  /** Fires when a principal data channel opens (collab can retry reuse immediately). */
  subscribeLinkOpen(listener: PrincipalLinkOpenListener): () => void {
    this.linkOpenListeners.add(listener);
    return () => {
      this.linkOpenListeners.delete(listener);
    };
  }

  /** The principal session's poll kick, or null when no principal session is joined. */
  setPrincipalPoller(poll: (() => void) | null): void {
    this.principalPoller = poll;
  }

  /**
   * A collab room shows a new peer of this user. Their principal offer may be
   * waiting on the server while our principal poll idles at 20 s, so poll now.
   */
  requestPrincipalPoll(username: string, now = Date.now()): boolean {
    if (!username || !this.principalPoller) return false;
    const last = this.principalWokenAt.get(username);
    if (last !== undefined && now - last < PRINCIPAL_WAKE_COOLDOWN_MS) return false;
    this.principalWokenAt.set(username, now);
    this.principalPoller();
    return true;
  }

  /** Called when the suite principal RTC session completes signaling join. */
  markPrincipalJoinAttempted(): void {
    if (this.principalJoinAttempted) return;
    this.principalJoinAttempted = true;
    for (const resolve of this.principalJoinWaiters) resolve();
    this.principalJoinWaiters.clear();
  }

  hasPrincipalJoinAttempted(): boolean {
    return this.principalJoinAttempted;
  }

  /**
   * Resolves once the principal mesh has joined signaling (or immediately when
   * already joined). Times out so guest/offline trees are not blocked forever.
   */
  waitForPrincipalJoinAttempt(
    timeoutMs = PRINCIPAL_JOIN_WAIT_MS,
    scheduleTimeout: typeof setTimeout = setTimeout.bind(globalThis),
  ): Promise<void> {
    if (this.principalJoinAttempted) return Promise.resolve();
    return new Promise((resolve) => {
      let settled = false;
      const finish = (): void => {
        if (settled) return;
        settled = true;
        this.principalJoinWaiters.delete(finish);
        resolve();
      };
      this.principalJoinWaiters.add(finish);
      scheduleTimeout(finish, timeoutMs);
    });
  }

  private notifyLinks(): void {
    for (const listener of this.linkListeners) listener();
  }

  private notifyLinkOpen(username: string, principalPeerId: string): void {
    for (const listener of this.linkOpenListeners) {
      listener(username, principalPeerId);
    }
  }
}

function signalKey(channel: SignalingChannel, room: string): string {
  return `${channel}\0${room}`;
}

let singleton = new PrincipalLinkRegistry();

export function getPrincipalLinkRegistry(): PrincipalLinkRegistry {
  return singleton;
}

export function resetPrincipalLinkRegistryForTests(): void {
  singleton = new PrincipalLinkRegistry();
}
