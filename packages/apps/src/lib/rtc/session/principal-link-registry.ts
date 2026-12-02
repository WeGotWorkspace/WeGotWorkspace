import type { CollabReuseEnvelope } from "@/lib/rtc/session/collab-reuse-envelope";
import type {
  MeetPeerSignalEnvelope,
  MeetPeerSignalListener,
} from "@/lib/rtc/session/meet-peer-signal-envelope";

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

  registerLink(link: PrincipalLink): void {
    const wasLive = this.links.has(link.principalPeerId);
    this.links.set(link.principalPeerId, link);
    if (!wasLive) this.notifyLinkOpen(link.username, link.principalPeerId);
  }

  unregisterLink(principalPeerId: string): void {
    if (!this.links.delete(principalPeerId)) return;
    this.notifyLinks();
  }

  /** Drop links whose principal peer id is not in `liveIds` (DC closed / roster gone). */
  retain(liveIds: ReadonlySet<string>): void {
    let changed = false;
    for (const id of [...this.links.keys()]) {
      if (liveIds.has(id)) continue;
      this.links.delete(id);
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

  private readonly meetSignalListeners = new Set<MeetPeerSignalListener>();

  /** SPIKE: Meet signal from a presence link. The username is server-derived (principal roster). */
  receiveMeetSignal(
    fromUsername: string,
    fromPrincipalPeerId: string,
    envelope: MeetPeerSignalEnvelope,
  ): void {
    for (const listener of this.meetSignalListeners) {
      listener(fromUsername, fromPrincipalPeerId, envelope);
    }
  }

  subscribeMeetSignal(listener: MeetPeerSignalListener): () => void {
    this.meetSignalListeners.add(listener);
    return () => {
      this.meetSignalListeners.delete(listener);
    };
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

let singleton = new PrincipalLinkRegistry();

export function getPrincipalLinkRegistry(): PrincipalLinkRegistry {
  return singleton;
}

export function resetPrincipalLinkRegistryForTests(): void {
  singleton = new PrincipalLinkRegistry();
}
