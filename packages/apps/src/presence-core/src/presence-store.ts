import { wgwCurrentAccessToken } from "@/lib/api/wgw/http";
import { CheckNowThrottle } from "@/lib/jmap-client/push/check-now-throttle";
import type { InboundWake, MeshCheckNowPort } from "@/lib/jmap-client/push/mesh-check-now";
import { encodePrincipalRoomId } from "@/lib/rtc/room-id";
import {
  getPrincipalLinkRegistry,
  type PrincipalLinkRegistry,
} from "@/lib/rtc/session/principal-link-registry";
import { FollowerPresenceSession } from "@/presence-core/src/follower-presence-session";
import { PrincipalSignalRelay } from "@/presence-core/src/principal-signal-relay";
import { sendPresenceLeaveBeacon } from "@/presence-core/src/presence-leave-beacon";
import { presenceCheckNowEnvelope } from "@/presence-core/src/presence-envelope";
import { PresenceRoomWakes } from "@/presence-core/src/presence-room-wakes";
import {
  toPresenceCheckNowEvent,
  toPresenceMeetFanoutEvent,
} from "@/presence-core/src/presence-fanout-events";
import type { PresenceJoinMode } from "@/presence-core/src/presence-join-timing";
import {
  type PresenceChatMessage,
  type PresenceCoworker,
  type PresenceEnvelope,
  type PresenceEnvelopeEvent,
  type PresenceMeetFanoutEvent,
  type PresenceMeshSession,
  type PresenceSnapshot,
  type PresenceUserStatus,
} from "@/presence-core/src/presence-types";
import { presenceMeshLinks } from "@/presence-core/src/presence-mesh-links";
import {
  PrincipalTabCoordinator,
  type PrincipalRosterSnapshot,
  type PrincipalTabSyncHandlers,
} from "@/presence-core/src/principal-tab-sync";

export type PresenceVisibilityPort = {
  getState: () => DocumentVisibilityState;
  subscribe: (listener: () => void) => () => void;
};

function defaultVisibilityPort(): PresenceVisibilityPort | null {
  if (typeof document === "undefined") return null;
  return {
    getState: () => document.visibilityState,
    subscribe: (listener) => {
      document.addEventListener("visibilitychange", listener);
      return () => document.removeEventListener("visibilitychange", listener);
    },
  };
}

export type PresenceStoreOptions = {
  createSession: () => PresenceMeshSession;
  /** `eager` joins on start; `lazy` defers the join until the tab is visible. */
  joinMode: PresenceJoinMode;
  /**
   * When true, only the sticky BroadcastChannel leader dials the principal mesh;
   * follower windows proxy envelopes (Phase 4 / #695). Default false for unit tests.
   */
  crossWindowLeader?: boolean;
  createTabCoordinator?: (handlers: PrincipalTabSyncHandlers) => PrincipalTabCoordinator;
  /** This window's presence links (tests inject their own). */
  linkRegistry?: PrincipalLinkRegistry;
  visibility?: PresenceVisibilityPort | null;
  now?: () => number;
  setTimeoutFn?: typeof setTimeout;
  clearTimeoutFn?: typeof clearTimeout;
  typingTtlMs?: number;
  channelTypingTtlMs?: number;
  /** Team room of a Project room this user is a member of: enables the relay (#2980 Decision 5). */
  wakeRelayTeamRoomOf?: (projectRoom: string) => string | null;
};

const DEFAULT_TYPING_TTL_MS = 5000;

/** Channel typing outlives the ~4s sender heartbeat so continuous typing never flickers. */
const DEFAULT_CHANNEL_TYPING_TTL_MS = 6000;

const MAX_CHAT_HISTORY = 200;

function createInitialSnapshot(): PresenceSnapshot {
  return {
    status: "idle",
    selfUsername: null,
    roster: [],
    chat: [],
    typingUsernames: [],
    channelTyping: {},
  };
}

/**
 * Suite-level principal presence store (framework-free; `subscribe`/`getSnapshot`
 * are `useSyncExternalStore`-compatible). One mesh session carries presence, chat,
 * and typing envelopes over data channels. Live, that session spans one room per
 * own Team (`TeamPresenceSession`, #1921); the roster merges peers by username.
 *
 * Join timing: `eager` joins on `start()`; `lazy` (mobile) waits until the tab is
 * visible and retries on every resume until joined — the mesh itself already
 * fast-polls when the tab becomes visible, so resume reconnects need no extra kick.
 *
 * Cross-window leadership (`crossWindowLeader`): sticky BC election so only one
 * window dials; followers use {@link FollowerPresenceSession}. Leader close →
 * handoff with an expected ~0.5–2 s reconnect blip (PeerConnection cannot move).
 */
export class PresenceStore implements MeshCheckNowPort {
  private snapshot: PresenceSnapshot = createInitialSnapshot();

  private readonly listeners = new Set<() => void>();

  private readonly meetListeners = new Set<(event: PresenceMeetFanoutEvent) => void>();

  private readonly checkNowListeners = new Set<(wake: InboundWake) => void>();

  private readonly meetJoinHintListeners = new Set<(room: string) => void>();

  private session: PresenceMeshSession | null = null;

  private followerSession: FollowerPresenceSession | null = null;

  private coordinator: PrincipalTabCoordinator | null = null;

  /** Carries a follower window's call signaling through the leader's links (#2544). */
  private signalRelay: PrincipalSignalRelay | null = null;

  private unsubscribeSession: (() => void) | null = null;

  private unsubscribeVisibility: (() => void) | null = null;

  private readonly visibility: PresenceVisibilityPort | null;

  private readonly now: () => number;

  private readonly scheduleTimeout: typeof setTimeout;

  private readonly cancelTimeout: typeof clearTimeout;

  private readonly typingTtlMs: number;

  private readonly channelTypingTtlMs: number;

  private readonly crossWindowLeader: boolean;

  private readonly createTabCoordinator: (
    handlers: PrincipalTabSyncHandlers,
  ) => PrincipalTabCoordinator;

  private selfUsername = "";

  private selfDisplayName = "";

  private selfStatus: PresenceUserStatus = "online";

  private joinInFlight = false;

  private joined = false;

  private stopped = false;

  private isMeshLeader = false;
  /** Bumped per role transition so a slow, stale one cannot overwrite a newer one. */
  private roleGeneration = 0;

  private chatCounter = 0;

  /** Latest reported status per remote peer id (multi-tab peers merge by username). */
  private readonly peerStatuses = new Map<string, PresenceUserStatus>();

  /** username -> typing indicator expiry timestamp. */
  private readonly typingUntil = new Map<string, number>();

  private typingTimer: ReturnType<typeof setTimeout> | null = null;

  /** channel id -> username -> typing expiry timestamp. */
  private readonly channelTypingUntil = new Map<string, Map<string, number>>();

  private channelTypingTimer: ReturnType<typeof setTimeout> | null = null;

  private readonly checkNowThrottle: CheckNowThrottle;

  /** Team and Project room wakes and the collaborator relay (#2982). */
  private readonly roomWakes: PresenceRoomWakes;

  constructor(private readonly options: PresenceStoreOptions) {
    this.visibility =
      options.visibility === undefined ? defaultVisibilityPort() : options.visibility;
    this.now = options.now ?? (() => Date.now());
    this.scheduleTimeout = options.setTimeoutFn ?? setTimeout.bind(globalThis);
    this.cancelTimeout = options.clearTimeoutFn ?? clearTimeout.bind(globalThis);
    this.typingTtlMs = options.typingTtlMs ?? DEFAULT_TYPING_TTL_MS;
    this.channelTypingTtlMs = options.channelTypingTtlMs ?? DEFAULT_CHANNEL_TYPING_TTL_MS;
    this.crossWindowLeader = options.crossWindowLeader ?? false;
    this.createTabCoordinator =
      options.createTabCoordinator ?? ((handlers) => new PrincipalTabCoordinator(handlers));
    this.checkNowThrottle = new CheckNowThrottle({
      send: (usernames) => this.sendToUsernames(usernames, presenceCheckNowEnvelope()),
      now: this.now,
      setTimeoutFn: (callback, ms) => this.scheduleTimeout(callback, ms),
      clearTimeoutFn: (handle) => this.cancelTimeout(handle as ReturnType<typeof setTimeout>),
    });
    this.roomWakes = new PresenceRoomWakes({
      joinedSession: () =>
        this.session && this.joined
          ? { session: this.session, selfUsername: this.selfUsername }
          : null,
      teamRoomOf: options.wakeRelayTeamRoomOf,
      now: this.now,
      setTimeoutFn: (callback, ms) => this.scheduleTimeout(callback, ms),
      clearTimeoutFn: (handle) => this.cancelTimeout(handle as ReturnType<typeof setTimeout>),
    });
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  /** Meet acceleration envelopes, after sender-username checks. Apply is `meet-mesh-sot`. */
  subscribeMeetFanout = (listener: (event: PresenceMeetFanoutEvent) => void): (() => void) => {
    this.meetListeners.add(listener);
    return () => {
      this.meetListeners.delete(listener);
    };
  };

  /** An open data channel to another user's peer (#1943); a follower reads the leader's roster. */
  meshLinked = (): boolean => presenceMeshLinks(this.session, this.selfUsername).linked;

  /** Every other user's peer in the room is linked (#2984, `presenceMeshLinks`). */
  meshComplete = (): boolean => presenceMeshLinks(this.session, this.selfUsername).complete;

  /** Calls `listener` when {@link meshLinked} or {@link meshComplete} changes. */
  subscribeMeshLinked = (listener: () => void): (() => void) => {
    const read = () => {
      const { linked, complete } = presenceMeshLinks(this.session, this.selfUsername);
      return `${linked}:${complete}`;
    };
    let last = read();
    return this.subscribe(() => {
      const next = read();
      if (next === last) return;
      last = next;
      listener();
    });
  };

  /** A peer's content-free `check-now`: ask the server, never trust the mesh for data. */
  subscribeCheckNow = (listener: (wake: InboundWake) => void): (() => void) => {
    this.checkNowListeners.add(listener);
    return () => {
      this.checkNowListeners.delete(listener);
    };
  };

  /** Meet join hints. The call polls only when the room matches. */
  subscribeMeetJoinHint = (listener: (room: string) => void): (() => void) => {
    this.meetJoinHintListeners.add(listener);
    return () => {
      this.meetJoinHintListeners.delete(listener);
    };
  };

  getSnapshot = (): PresenceSnapshot => this.snapshot;

  /** Whether this window currently owns the principal mesh dial (cross-window mode). */
  get meshLeader(): boolean {
    return this.crossWindowLeader ? this.isMeshLeader : true;
  }

  /** Begin presence for the authenticated user. Join now (eager) or on visibility (lazy). */
  start(self: { username: string; displayName: string }): void {
    if (this.session || this.coordinator) return;
    this.stopped = false;
    this.selfUsername = self.username;
    this.selfDisplayName = self.displayName.trim() || self.username;
    this.update({ selfUsername: this.selfUsername });

    if (this.crossWindowLeader) {
      this.coordinator = this.createTabCoordinator({
        onBecomeLeader: () => {
          void this.onBecomeLeader();
        },
        onResignLeader: () => {
          void this.onResignLeader();
        },
        onEnvelopeFromFollower: ({ envelope, peerId, room }) => {
          if (!this.isMeshLeader || !this.session) return;
          if (room) {
            // Only wakes go to a room; the follower's own throttle already spaced them.
            if (envelope.kind === "check-now") this.roomWakes.sendNow(room);
            return;
          }
          if (peerId) this.session.sendTo(peerId, envelope);
          else this.session.broadcast(envelope);
        },
        onEnvelopeFromLeader: ({ peerId, envelope, room }) => {
          this.followerSession?.applyEnvelope(peerId, envelope, room);
        },
        onRosterFromLeader: (snapshot) => {
          this.followerSession?.applyRoster(snapshot);
          this.signalRelay?.onLeaderRoster(linkedUsernames(snapshot));
          if (!this.joined) {
            this.joined = true;
            getPrincipalLinkRegistry().markPrincipalJoinAttempted();
            this.update({ status: "online" });
          }
        },
        onNewFollower: () => {
          // Before our own join there is no roster yet; the join publishes it.
          if (this.joined) this.relayRosterToFollowers();
        },
        onOwnerPageHide: () => this.sendOwnerLeaveBeacon(),
        onSignalMessage: (message) => this.signalRelay?.handle(message),
        onTabGone: (tabId) => this.signalRelay?.dropTab(tabId),
      });
      const coordinator = this.coordinator;
      this.signalRelay = new PrincipalSignalRelay({
        registry: this.options.linkRegistry ?? getPrincipalLinkRegistry(),
        tabId: coordinator.tabId,
        post: (message) => coordinator.publishSignal(message),
      });
      // Cold followers never see onResignLeader — attach the proxy while waiting / after loss.
      // During election grace the tab is not yet leader; stay on the follower proxy until
      // onBecomeLeader swaps in the real mesh session. Attach before start() so the
      // proxy is ready for the leader's roster answering our first ping.
      this.attachFollowerSession();
      this.update({ status: "waiting" });
      this.coordinator.start();
      return;
    }

    this.attachRealSession();
    if (this.options.joinMode === "eager" || this.isVisible()) void this.joinNow();
    else this.update({ status: "waiting" });
    this.installLazyVisibility();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    this.unsubscribeVisibility?.();
    this.unsubscribeVisibility = null;
    this.signalRelay?.stop();
    this.signalRelay = null;
    this.coordinator?.stop();
    this.coordinator = null;
    this.isMeshLeader = false;
    this.unsubscribeSession?.();
    this.unsubscribeSession = null;
    if (this.typingTimer !== null) {
      this.cancelTimeout(this.typingTimer);
      this.typingTimer = null;
    }
    if (this.channelTypingTimer !== null) {
      this.cancelTimeout(this.channelTypingTimer);
      this.channelTypingTimer = null;
    }
    this.channelTypingUntil.clear();
    this.meetListeners.clear();
    this.checkNowListeners.clear();
    this.checkNowThrottle.dispose();
    this.roomWakes.dispose();
    const session = this.session;
    this.session = null;
    this.followerSession = null;
    this.joined = false;
    this.snapshot = createInitialSnapshot();
    this.notify();
    if (session) await session.leave();
  }

  sendChat(body: string): void {
    const trimmed = body.trim();
    if (!trimmed || !this.session || !this.joined) return;
    this.chatCounter += 1;
    const message: PresenceChatMessage = {
      id: `${this.selfUsername}:${this.now()}:${this.chatCounter}`,
      fromUsername: this.selfUsername,
      fromName: this.selfDisplayName,
      body: trimmed,
      ts: this.now(),
      isSelf: true,
    };
    this.session.broadcast({ v: 1, kind: "chat", id: message.id, body: trimmed, ts: message.ts });
    this.appendChat(message);
  }

  sendTyping(): void {
    if (!this.session || !this.joined) return;
    this.session.broadcast({ v: 1, kind: "typing" });
  }

  /** Heartbeat "typing in channel" signal; a no-op while the mesh is not joined. */
  sendChannelTyping(channelId: string): void {
    if (!channelId || !this.session || !this.joined) return;
    this.session.broadcast({ v: 1, kind: "typing", channel: channelId });
  }

  /** Early retraction (send/blur/cleared composer); receivers otherwise expire by TTL. */
  stopChannelTyping(channelId: string): void {
    if (!channelId || !this.session || !this.joined) return;
    this.session.broadcast({ v: 1, kind: "typing", channel: channelId, stop: true });
  }

  /**
   * After a successful write: a throttled `check-now` to these users (#1662).
   * A follower window's send goes out through the leader's mesh.
   */
  sendCheckNow(usernames: readonly string[]): void {
    this.checkNowThrottle.request(usernames);
  }

  /** Presence carries the Team rooms and the Project rooms (#2982). */
  holdsRoom = (room: string): boolean => this.roomWakes.holdsRoom(room);

  /**
   * Room wake after a write: one `check-now` to every linked peer of the room except this user's
   * own, at most once per room per gap. A follower window's wake goes out through the leader.
   */
  sendRoomWake = (room: string): void => this.roomWakes.request(room);

  /**
   * Targeted send for Meet / check-now payloads. Looks up every live peer id for each
   * username (multi-tab) and never broadcasts — missing peers just miss the
   * hint and wait for the poll / VAPID path.
   */
  sendToUsernames(usernames: readonly string[], envelope: PresenceEnvelope): void {
    if (!this.session || !this.joined || usernames.length === 0) return;
    const selfKey = this.selfUsername.trim().toLowerCase();
    const targets = new Set(
      usernames.map((name) => name.trim().toLowerCase()).filter((name) => name && name !== selfKey),
    );
    if (targets.size === 0) return;
    const { session } = this;
    if (session.peersForUsername) {
      for (const username of targets) {
        for (const peer of session.peersForUsername(username)) session.sendTo(peer.id, envelope);
      }
      return;
    }
    for (const peer of session.getRoomPeers()) {
      const username = (peer.user ?? "").trim().toLowerCase();
      if (!targets.has(username)) continue;
      session.sendTo(peer.id, envelope);
    }
  }

  setAway(away: boolean): void {
    const status: PresenceUserStatus = away ? "away" : "online";
    if (status === this.selfStatus) return;
    this.selfStatus = status;
    this.session?.broadcast({ v: 1, kind: "presence", status });
  }

  private async onBecomeLeader(): Promise<void> {
    if (this.stopped) return;
    this.isMeshLeader = true;
    const generation = ++this.roleGeneration;
    await this.detachSession();
    if (this.stopped || generation !== this.roleGeneration) return;
    this.signalRelay?.becomeLeader();
    this.attachRealSession();
    this.joined = false;
    this.installLazyVisibility();
    if (this.options.joinMode === "eager" || this.isVisible()) void this.joinNow();
    else this.update({ status: "waiting" });
  }

  private async onResignLeader(): Promise<void> {
    if (this.stopped) return;
    this.isMeshLeader = false;
    this.unsubscribeVisibility?.();
    this.unsubscribeVisibility = null;
    const generation = ++this.roleGeneration;
    await this.detachSession();
    if (this.stopped || generation !== this.roleGeneration) return;
    this.attachFollowerSession();
    this.joined = false;
    this.update({ status: "waiting" });
  }

  private attachRealSession(): void {
    this.followerSession = null;
    this.session = this.options.createSession();
    this.unsubscribeSession = this.session.onEvent((event) => {
      if (event.type === "roster") {
        this.publishRoster();
        this.relayRosterToFollowers();
      } else if (event.type === "dc-open") {
        this.session?.sendTo(event.peerId, { v: 1, kind: "presence", status: this.selfStatus });
        this.publishRoster();
        this.relayRosterToFollowers();
      } else if (event.type === "envelope") {
        this.handleEnvelope(event, true);
        this.coordinator?.publishEnvelopeIn(event.peerId, event.envelope, event.room);
      }
    });
  }

  private attachFollowerSession(): void {
    const proxy = new FollowerPresenceSession((envelope, peerId, room) => {
      this.coordinator?.publishEnvelopeOut(envelope, peerId, room);
    });
    this.followerSession = proxy;
    this.session = proxy;
    this.signalRelay?.becomeFollower();
    this.unsubscribeSession = this.session.onEvent((event) => {
      if (event.type === "roster") {
        this.publishRoster();
      } else if (event.type === "envelope") {
        this.handleEnvelope(event, false);
      }
    });
  }

  private async detachSession(): Promise<void> {
    this.unsubscribeSession?.();
    this.unsubscribeSession = null;
    const session = this.session;
    this.session = null;
    this.followerSession = null;
    this.joined = false;
    this.joinInFlight = false;
    if (session) await session.leave();
  }

  private relayRosterToFollowers(): void {
    const session = this.session;
    if (!this.isMeshLeader || !session) return;
    const peers = session.getRoomPeers();
    let targetPeerIds: Record<string, string[]> | undefined;
    if (session.peersForUsername) {
      // A Map, so a username such as "__proto__" or "constructor" is an ordinary key.
      const picked = new Map<string, string[]>();
      for (const peer of peers) {
        const key = (peer.user ?? "").trim().toLowerCase();
        if (key && !picked.has(key)) {
          picked.set(
            key,
            session.peersForUsername(key).map((target) => target.id),
          );
        }
      }
      targetPeerIds = Object.fromEntries(picked);
    }
    this.coordinator?.publishRosterState({
      peers,
      selfPeerId: null,
      linkedPeerIds: peers.filter((peer) => session.isLinked(peer.id)).map((peer) => peer.id),
      targetPeerIds,
      roomFull: session.roomFull?.() ? true : undefined,
    });
  }

  private installLazyVisibility(): void {
    this.unsubscribeVisibility?.();
    this.unsubscribeVisibility = null;
    if (this.options.joinMode !== "lazy") return;
    this.unsubscribeVisibility =
      this.visibility?.subscribe(() => {
        if (this.isVisible() && !this.joined && (!this.crossWindowLeader || this.isMeshLeader)) {
          void this.joinNow();
        }
      }) ?? null;
  }

  private isVisible(): boolean {
    return (this.visibility?.getState() ?? "visible") === "visible";
  }

  /** Keepalive leave from the tab that owns the principal session, one per Team room. */
  private sendOwnerLeaveBeacon(): void {
    if (!this.joined) return;
    const bearerToken = wgwCurrentAccessToken();
    for (const { room, peerId } of this.session?.ownPeers?.() ?? []) {
      sendPresenceLeaveBeacon({ roomId: encodePrincipalRoomId(room), peerId, bearerToken });
    }
  }

  private async joinNow(): Promise<void> {
    if (!this.session || this.joined || this.joinInFlight) return;
    if (this.crossWindowLeader && !this.isMeshLeader) return;
    const session = this.session;
    this.joinInFlight = true;
    this.update({ status: "joining" });
    try {
      const joined = await session.join(this.selfDisplayName);
      if (this.stopped || this.session !== session) return;
      if (joined.superseded) {
        this.update({ status: "waiting" });
        return;
      }
      this.joined = true;
      getPrincipalLinkRegistry().markPrincipalJoinAttempted();
      this.update({ status: "online" });
      this.publishRoster();
      this.relayRosterToFollowers();
    } catch {
      if (this.stopped || this.session !== session) return;
      // Collab waits PRINCIPAL_JOIN_WAIT_MS on this flag before dialing its own
      // mesh. A failed join is still an attempt, or every document stalls 8s.
      getPrincipalLinkRegistry().markPrincipalJoinAttempted();
      // Lazy mode retries on the next visibility resume; eager sessions surface the error.
      this.update({ status: this.options.joinMode === "lazy" ? "waiting" : "error" });
    } finally {
      if (this.session === session) this.joinInFlight = false;
    }
  }

  /** `dialing`: this window holds the mesh (not a follower proxy), so it may relay a wake. */
  private handleEnvelope(event: PresenceEnvelopeEvent, dialing: boolean): void {
    const { peerId, envelope, room } = event;
    if (envelope.kind === "presence") {
      this.peerStatuses.set(peerId, envelope.status);
      this.publishRoster();
      return;
    }

    const sender = this.session?.getRoomPeers().find((peer) => peer.id === peerId);
    const senderUsername = sender?.user ?? "";

    if (envelope.kind === "chat") {
      if (senderUsername) this.typingUntil.delete(senderUsername);
      this.appendChat({
        id: envelope.id,
        fromUsername: senderUsername,
        fromName: sender?.name ?? "Coworker",
        body: envelope.body,
        ts: envelope.ts,
        isSelf: false,
      });
      return;
    }

    if (envelope.kind === "meet-join-hint") {
      if (senderUsername && senderUsername !== this.selfUsername) {
        for (const listener of this.meetJoinHintListeners) listener(envelope.room);
      }
      return;
    }

    if (envelope.kind === "typing" && senderUsername && senderUsername !== this.selfUsername) {
      if (envelope.channel) {
        this.handleChannelTyping(envelope.channel, senderUsername, envelope.stop === true);
        return;
      }
      this.typingUntil.set(senderUsername, this.now() + this.typingTtlMs);
      this.scheduleTypingExpiry();
      this.publishTyping();
      return;
    }

    if (!senderUsername || senderUsername === this.selfUsername) return;

    const fanout = toPresenceMeetFanoutEvent(envelope, senderUsername);
    if (fanout) {
      this.emitMeetFanout(fanout);
      return;
    }

    if (toPresenceCheckNowEvent(envelope, senderUsername)) {
      this.emitCheckNow({ room: room ?? null, sender: senderUsername, heardOnOwnMesh: dialing });
    }
  }

  private emitMeetFanout(event: PresenceMeetFanoutEvent): void {
    for (const listener of this.meetListeners) listener(event);
  }

  private emitCheckNow(wake: InboundWake): void {
    this.roomWakes.onInbound(wake, wake.heardOnOwnMesh === true);
    for (const listener of this.checkNowListeners) listener(wake);
  }

  private handleChannelTyping(channelId: string, username: string, stop: boolean): void {
    const channelMap = this.channelTypingUntil.get(channelId);
    if (stop) {
      if (!channelMap?.delete(username)) return;
      if (channelMap.size === 0) this.channelTypingUntil.delete(channelId);
      this.publishChannelTyping();
      return;
    }
    const map = channelMap ?? new Map<string, number>();
    if (!channelMap) this.channelTypingUntil.set(channelId, map);
    map.set(username, this.now() + this.channelTypingTtlMs);
    this.scheduleChannelTypingExpiry();
    this.publishChannelTyping();
  }

  private appendChat(message: PresenceChatMessage): void {
    if (this.snapshot.chat.some((line) => line.id === message.id)) return;
    const chat = [...this.snapshot.chat, message].slice(-MAX_CHAT_HISTORY);
    this.update({ chat, typingUsernames: this.currentTypingUsernames() });
  }

  /**
   * Roster of online coworkers: server roster (usernames via the `user` field)
   * deduplicated across tabs, self excluded, `away` only when every session of a
   * user reports away.
   */
  private publishRoster(): void {
    const byUsername = new Map<string, PresenceCoworker & { allAway: boolean }>();
    for (const peer of this.session?.getRoomPeers() ?? []) {
      const username = peer.user ?? "";
      if (!username || username === this.selfUsername) continue;
      const status = this.peerStatuses.get(peer.id) ?? "online";
      const existing = byUsername.get(username);
      if (existing) {
        existing.allAway = existing.allAway && status === "away";
        existing.status = existing.allAway ? "away" : "online";
      } else {
        byUsername.set(username, {
          username,
          name: peer.name,
          status,
          allAway: status === "away",
        });
      }
    }
    const roster = [...byUsername.values()]
      .map(({ allAway: _allAway, ...coworker }) => coworker)
      .sort((a, b) => a.name.localeCompare(b.name));
    this.update({ roster });
  }

  private currentTypingUsernames(): string[] {
    const now = this.now();
    for (const [username, until] of this.typingUntil) {
      if (until <= now) this.typingUntil.delete(username);
    }
    return [...this.typingUntil.keys()].sort();
  }

  private publishTyping(): void {
    this.update({ typingUsernames: this.currentTypingUsernames() });
  }

  private scheduleTypingExpiry(): void {
    if (this.typingTimer !== null) return;
    this.typingTimer = this.scheduleTimeout(() => {
      this.typingTimer = null;
      this.publishTyping();
      if (this.typingUntil.size > 0) this.scheduleTypingExpiry();
    }, this.typingTtlMs);
  }

  private currentChannelTyping(): Record<string, string[]> {
    const now = this.now();
    const result: Record<string, string[]> = {};
    for (const [channelId, byUsername] of this.channelTypingUntil) {
      for (const [username, until] of byUsername) {
        if (until <= now) byUsername.delete(username);
      }
      if (byUsername.size === 0) {
        this.channelTypingUntil.delete(channelId);
        continue;
      }
      result[channelId] = [...byUsername.keys()].sort();
    }
    return result;
  }

  private publishChannelTyping(): void {
    this.update({ channelTyping: this.currentChannelTyping() });
  }

  private scheduleChannelTypingExpiry(): void {
    if (this.channelTypingTimer !== null) return;
    this.channelTypingTimer = this.scheduleTimeout(() => {
      this.channelTypingTimer = null;
      this.publishChannelTyping();
      if (this.channelTypingUntil.size > 0) this.scheduleChannelTypingExpiry();
    }, this.channelTypingTtlMs);
  }

  private update(partial: Partial<PresenceSnapshot>): void {
    this.snapshot = { ...this.snapshot, ...partial };
    this.notify();
  }

  private notify(): void {
    for (const listener of this.listeners) listener();
  }
}

/** Users the leader holds an open presence link to, from its relayed roster. */
function linkedUsernames(snapshot: PrincipalRosterSnapshot): string[] {
  const linked = new Set(snapshot.linkedPeerIds ?? []);
  return snapshot.peers.filter((peer) => linked.has(peer.id)).map((peer) => peer.user ?? "");
}

export function createPresenceStore(options: PresenceStoreOptions): PresenceStore {
  return new PresenceStore(options);
}
