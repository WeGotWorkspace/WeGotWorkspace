import {
  browserWebLocks,
  heldLockSuffixes,
  holdWebLock,
  type WebLocks,
} from "@/lib/jmap-client/push/web-locks-leader";
import type { RtcPeerDescriptor } from "@/lib/rtc/types";
import type { PresenceEnvelope } from "@/presence-core/src/presence-types";
import {
  isPrincipalSignalTabMessage,
  type PrincipalSignalTabMessage,
} from "@/presence-core/src/principal-signal-relay";

/** Workspace-wide principal mesh tab channel (not per-room). */
export const PRINCIPAL_TAB_CHANNEL = "wgw.principal.tab";

export const PRINCIPAL_TAB_PING_INTERVAL_MS = 2000;
/**
 * Used only when electing with **no** known leader (cold start / post-resign):
 * drop tabs that have not pinged recently from the candidate set.
 *
 * Do **not** use this as a lease to steal leadership — Chrome throttles timers in
 * background tabs, so a hidden leader's pings go silent while the tab is still alive.
 * Sticky handoff is resign / `pagehide` / `tab-leave`, or a silent leader whose
 * alive lock is gone (see `PRINCIPAL_TAB_ALIVE_LOCK_PREFIX`).
 */
export const PRINCIPAL_LEADER_STALE_MS = 6000;
/**
 * Each tab holds the Web Lock `PREFIX + tabId` while it lives. The browser releases it
 * when the tab goes away by any route: a crash, a killed renderer, a discarded tab, which
 * all skip `pagehide`. A follower whose leader went silent asks whether the lock is still
 * held; when it is not, the leader is gone and the follower elects again. A throttled
 * background leader still holds its lock and keeps leadership.
 */
export const PRINCIPAL_TAB_ALIVE_LOCK_PREFIX = "wgw.principal.tab.alive.";
/**
 * Wait this long after `start()` before claiming leadership. BroadcastChannel
 * delivery is async — without a listen window a second tab elects itself, then
 * sticky election preserves a split brain with the existing leader.
 */
export const PRINCIPAL_ELECTION_GRACE_MS = 150;

export type PrincipalTabPresence = {
  tabId: string;
  visible: boolean;
  lastSeen: number;
};

export type PrincipalRosterSnapshot = {
  peers: RtcPeerDescriptor[];
  selfPeerId: string | null;
  /** Peers with an open data channel. Missing from a tab on an older build. */
  linkedPeerIds?: string[];
  /** Per lower-cased username: the peer ids the leader sends a targeted envelope to. */
  targetPeerIds?: Record<string, string[]>;
  /** A Team room is at its peer cap, or refused this browser (`roomFull`). Missing on an older build. */
  roomFull?: boolean;
};

/**
 * BroadcastChannel messages for principal-mesh leadership + follower proxying.
 * Envelope traffic is proxied so follower windows never dial the principal room.
 */
export type PrincipalTabMessage =
  | {
      type: "tab-ping";
      tabId: string;
      visible: boolean;
      at: number;
      /** True when this tab currently owns the principal mesh dial. */
      isLeader?: boolean;
    }
  | { type: "tab-leave"; tabId: string; at: number }
  | { type: "leader-resign"; tabId: string; at: number }
  | {
      type: "envelope-out";
      fromTab: string;
      envelope: PresenceEnvelope;
      /** When set, leader `sendTo`s this peer; otherwise broadcasts. */
      peerId?: string;
      /**
       * A room wake (#2982): the leader wakes this room's peers instead of broadcasting. A leader
       * tab on an older build ignores `room` and broadcasts the content-free wake until reload.
       */
      room?: string;
    }
  | {
      type: "envelope-in";
      fromTab: string;
      peerId: string;
      envelope: PresenceEnvelope;
      /** The room it came in on. Missing from a leader on an older build. */
      room?: string;
    }
  | ({ type: "roster-state"; fromTab: string } & PrincipalRosterSnapshot)
  | PrincipalSignalTabMessage;

export type PrincipalTabSyncHandlers = {
  onBecomeLeader: () => void;
  onResignLeader: () => void;
  onEnvelopeFromFollower: (msg: {
    fromTab: string;
    envelope: PresenceEnvelope;
    peerId?: string;
    room?: string;
  }) => void;
  onEnvelopeFromLeader: (msg: {
    peerId: string;
    envelope: PresenceEnvelope;
    room?: string;
  }) => void;
  onRosterFromLeader: (snapshot: PrincipalRosterSnapshot) => void;
  /**
   * Leader only: a tab this leader did not know yet pinged. The leader relays its
   * roster on every principal poll, so without a fresh copy a new follower waits
   * for the next poll (up to 4 s alone, up to 20 s once linked), and Docs/Sheets
   * cap that wait at 8 s before joining their own mesh.
   */
  onNewFollower?: () => void;
  /** Pagehide on the tab that owns the principal session. Followers must not leave. */
  onOwnerPageHide?: () => void;
  /**
   * `rtc-signal` relay (#2544): claims and outbound frames reach the leader,
   * inbound frames reach the one follower they are addressed to.
   */
  onSignalMessage?: (msg: PrincipalSignalTabMessage) => void;
  /** Any tab left (tab-leave / leader-resign), so the leader drops its claims. */
  onTabGone?: (tabId: string) => void;
};

/** Keeps the leader's per-user target map only when it is a record of string arrays. */
function sanitizeTargetPeerIds(value: unknown): Record<string, string[]> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const entries: [string, string[]][] = [];
  for (const [key, ids] of Object.entries(value)) {
    if (!Array.isArray(ids)) return undefined;
    entries.push([key, ids.filter((id): id is string => typeof id === "string")]);
  }
  return Object.fromEntries(entries);
}

export function createPrincipalTabId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `tab-${Math.random().toString(36).slice(2)}-${Date.now()}`;
}

export function isPrincipalTabStale(
  lastSeen: number,
  now: number = Date.now(),
  staleMs: number = PRINCIPAL_LEADER_STALE_MS,
): boolean {
  return now - lastSeen > staleMs;
}

export function pruneStalePrincipalTabs(
  tabs: Map<string, PrincipalTabPresence>,
  now: number = Date.now(),
): Map<string, PrincipalTabPresence> {
  const active = new Map<string, PrincipalTabPresence>();
  for (const [tabId, tab] of tabs) {
    if (!isPrincipalTabStale(tab.lastSeen, now)) active.set(tabId, tab);
  }
  return active;
}

/**
 * Sticky election: keep `currentLeaderId` until callers clear it (resign /
 * `tab-leave` / `leader-resign`). Silent pings must not trigger takeover —
 * background tabs often stop timers under Chrome throttling while still open.
 *
 * Only when there is no known leader (cold start or after explicit handoff),
 * pick the lexicographically smallest non-stale tab id. Visibility must not
 * bounce leadership.
 */
export function electStickyLeaderTabId(
  tabs: ReadonlyMap<string, PrincipalTabPresence>,
  currentLeaderId: string | null,
  now: number = Date.now(),
): string | null {
  if (currentLeaderId) {
    return currentLeaderId;
  }
  const active = pruneStalePrincipalTabs(new Map(tabs), now);
  if (active.size === 0) return null;
  const candidates = [...active.values()].sort((a, b) => a.tabId.localeCompare(b.tabId));
  return candidates[0]?.tabId ?? null;
}

/** Principal mesh keeps leadership across hide. */
export function shouldResignPrincipalOnHide(_isLeader: boolean, _visible: boolean): boolean {
  return false;
}

export function isPrincipalTabMessage(value: unknown): value is PrincipalTabMessage {
  if (!value || typeof value !== "object") return false;
  const msg = value as Partial<PrincipalTabMessage>;
  if (msg.type === "tab-ping" || msg.type === "tab-leave" || msg.type === "leader-resign") {
    return typeof msg.tabId === "string";
  }
  if (msg.type === "envelope-out") {
    return (
      typeof msg.fromTab === "string" &&
      !!msg.envelope &&
      typeof msg.envelope === "object" &&
      (msg.room === undefined || typeof msg.room === "string")
    );
  }
  if (msg.type === "envelope-in") {
    return (
      typeof msg.fromTab === "string" &&
      typeof msg.peerId === "string" &&
      !!msg.envelope &&
      typeof msg.envelope === "object" &&
      (msg.room === undefined || typeof msg.room === "string")
    );
  }
  if (msg.type === "roster-state") {
    return typeof msg.fromTab === "string" && Array.isArray(msg.peers);
  }
  return isPrincipalSignalTabMessage(value);
}

export function applyPrincipalTabPresenceMessage(
  tabs: Map<string, PrincipalTabPresence>,
  msg: PrincipalTabMessage,
  now: number = Date.now(),
): void {
  if (msg.type === "tab-ping") {
    tabs.set(msg.tabId, { tabId: msg.tabId, visible: msg.visible, lastSeen: msg.at || now });
    return;
  }
  if (msg.type === "tab-leave" || msg.type === "leader-resign") {
    tabs.delete(msg.tabId);
  }
}

/**
 * When a remote tab announces `isLeader`, adopt or reconcile so sticky self-election
 * after an isolated cold start cannot preserve a split brain.
 *
 * Contenders are reduced to the lexicographic minimum so N-way simultaneous
 * claims (3+ tabs) converge to one sticky winner — not only pairwise A↔B.
 * Followers must not overwrite a better `knownLeaderId` with a later, larger
 * claimant (that left mid-tier ids sticky and could deadlock after the true
 * leader exits).
 */
export function resolvePrincipalLeaderClaim(
  selfTabId: string,
  selfIsLeader: boolean,
  knownLeaderId: string | null,
  remoteTabId: string,
  remoteIsLeader: boolean,
): string | null {
  if (!remoteIsLeader || remoteTabId === selfTabId) return knownLeaderId;
  const contenders: string[] = [remoteTabId];
  if (knownLeaderId) contenders.push(knownLeaderId);
  if (selfIsLeader) contenders.push(selfTabId);
  contenders.sort((a, b) => a.localeCompare(b));
  return contenders[0] ?? knownLeaderId;
}

/**
 * Coordinates sticky leadership for the workspace principal mesh and proxies
 * presence envelopes between the leader window and follower windows.
 */
export class PrincipalTabCoordinator {
  private readonly tabs = new Map<string, PrincipalTabPresence>();

  private channel: BroadcastChannel | null = null;

  private pingTimer: ReturnType<typeof setInterval> | null = null;

  private electTimer: ReturnType<typeof setInterval> | null = null;

  private graceTimer: ReturnType<typeof setTimeout> | null = null;

  private isLeader = false;

  /** After grace, this tab may call `onBecomeLeader` (BC peers had time to ping). */
  private electionReady = false;

  /** Last known elected leader across the channel (may be this tab or another). */
  private knownLeaderId: string | null = null;

  private visible = typeof document === "undefined" ? true : document.visibilityState === "visible";

  private readonly onVisibilityChange: () => void;

  private readonly onPageHide: () => void;

  private readonly onPageShow: (event: PageTransitionEvent) => void;

  /**
   * Set on `pagehide`: this page is unloading (or entering the back/forward cache). It has
   * resigned and said goodbye, so it must not ping or elect again. Chrome fires
   * `visibilitychange` after `pagehide` on a reload; electing then let the dying tab claim
   * leadership with its own id, a follower deferred to it and kept the dead tab as its sticky
   * leader, and no tab dialed the mesh.
   */
  private departed = false;

  /** Releases this tab's alive lock. */
  private releaseAlive: (() => void) | null = null;

  /** At most one alive-lock query at a time. */
  private livenessCheck: Promise<void> | null = null;

  constructor(
    private readonly handlers: PrincipalTabSyncHandlers,
    readonly tabId: string = createPrincipalTabId(),
    private readonly channelName: string = PRINCIPAL_TAB_CHANNEL,
    private readonly locks: WebLocks | null = browserWebLocks(),
  ) {
    this.onVisibilityChange = () => {
      if (this.departed) return;
      this.visible = document.visibilityState === "visible";
      this.sendPing();
      // Sticky: never resign on hide — only refresh presence for diagnostics.
      this.runElection();
    };
    this.onPageHide = () => {
      if (this.departed) return;
      this.departed = true;
      this.dropAlive();
      if (this.isLeader) this.handlers.onOwnerPageHide?.();
      this.resignLeadership();
      this.post({ type: "tab-leave", tabId: this.tabId, at: Date.now() });
    };
    // Back from the back/forward cache: join the election again as a newcomer.
    this.onPageShow = (event) => {
      if (!event.persisted || !this.departed) return;
      this.departed = false;
      this.holdAlive();
      this.visible = document.visibilityState === "visible";
      this.knownLeaderId = null;
      this.beginElectionGrace();
    };
  }

  get meshLeader(): boolean {
    return this.isLeader;
  }

  get leaderTabId(): string | null {
    return this.knownLeaderId;
  }

  start(): void {
    this.departed = false;
    this.holdAlive();
    try {
      this.channel = new BroadcastChannel(this.channelName);
      this.channel.onmessage = (event) => this.handleMessage(event.data);
    } catch {
      this.channel = null;
    }

    this.beginElectionGrace();

    this.pingTimer = setInterval(() => this.sendPing(), PRINCIPAL_TAB_PING_INTERVAL_MS);
    this.electTimer = setInterval(() => this.runElection(), PRINCIPAL_TAB_PING_INTERVAL_MS);

    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", this.onVisibilityChange);
      window.addEventListener("pagehide", this.onPageHide);
      window.addEventListener("pageshow", this.onPageShow);
    }
  }

  private holdAlive(): void {
    if (!this.locks || this.releaseAlive) return;
    this.releaseAlive = holdWebLock(this.locks, PRINCIPAL_TAB_ALIVE_LOCK_PREFIX + this.tabId);
  }

  private dropAlive(): void {
    this.releaseAlive?.();
    this.releaseAlive = null;
  }

  /**
   * The known leader has been silent past the stale mark: when its alive lock is no longer
   * held, it died without a goodbye, so forget it and elect again.
   */
  private checkLeaderAlive(): void {
    const leaderId = this.knownLeaderId;
    if (!this.locks || this.livenessCheck || !leaderId || leaderId === this.tabId) return;
    const seen = this.tabs.get(leaderId);
    if (seen && !isPrincipalTabStale(seen.lastSeen)) return;
    this.livenessCheck = heldLockSuffixes(this.locks, PRINCIPAL_TAB_ALIVE_LOCK_PREFIX)
      .then((alive) => {
        if (alive.has(leaderId) || this.departed || this.knownLeaderId !== leaderId) return;
        this.tabs.delete(leaderId);
        this.handlers.onTabGone?.(leaderId);
        this.knownLeaderId = null;
        this.runElection();
      })
      .catch(() => undefined)
      .finally(() => {
        this.livenessCheck = null;
      });
  }

  /** Ping, then collect peer pings before electing (BC delivery is async). */
  private beginElectionGrace(): void {
    this.electionReady = false;
    this.tabs.clear();
    this.tabs.set(this.tabId, { tabId: this.tabId, visible: this.visible, lastSeen: Date.now() });
    this.sendPing();
    // A sitting leader's `isLeader` ping must win over this newcomer's own id.
    if (this.graceTimer) clearTimeout(this.graceTimer);
    this.graceTimer = setTimeout(() => {
      this.graceTimer = null;
      this.electionReady = true;
      this.runElection();
    }, PRINCIPAL_ELECTION_GRACE_MS);
  }

  stop(): void {
    this.dropAlive();
    if (this.graceTimer) clearTimeout(this.graceTimer);
    this.graceTimer = null;
    this.electionReady = false;

    if (this.isLeader) {
      this.isLeader = false;
      this.post({ type: "leader-resign", tabId: this.tabId, at: Date.now() });
    }
    this.post({ type: "tab-leave", tabId: this.tabId, at: Date.now() });

    if (this.pingTimer) clearInterval(this.pingTimer);
    if (this.electTimer) clearInterval(this.electTimer);
    this.pingTimer = null;
    this.electTimer = null;

    if (typeof document !== "undefined") {
      document.removeEventListener("visibilitychange", this.onVisibilityChange);
      window.removeEventListener("pagehide", this.onPageHide);
      window.removeEventListener("pageshow", this.onPageShow);
    }

    this.channel?.close();
    this.channel = null;
    this.tabs.clear();
    this.knownLeaderId = null;
  }

  /** Follower → leader: ask the leader to broadcast or send an envelope on the mesh. */
  publishEnvelopeOut(envelope: PresenceEnvelope, peerId?: string, room?: string): void {
    this.post({
      type: "envelope-out",
      fromTab: this.tabId,
      envelope,
      ...(peerId ? { peerId } : {}),
      ...(room ? { room } : {}),
    });
  }

  /** Leader → followers: relay an inbound mesh envelope. */
  publishEnvelopeIn(peerId: string, envelope: PresenceEnvelope, room?: string): void {
    if (!this.isLeader) return;
    this.post({
      type: "envelope-in",
      fromTab: this.tabId,
      peerId,
      envelope,
      ...(room ? { room } : {}),
    });
  }

  /** Signal relay traffic (#2544); the receiving side filters by role. */
  publishSignal(message: PrincipalSignalTabMessage): void {
    this.post(message);
  }

  /** Leader → followers: publish the current signaling roster snapshot. */
  publishRosterState(snapshot: PrincipalRosterSnapshot): void {
    if (!this.isLeader) return;
    this.post({ type: "roster-state", fromTab: this.tabId, ...snapshot });
  }

  private handleMessage(data: unknown): void {
    if (this.departed || !isPrincipalTabMessage(data)) return;

    if (data.type === "tab-ping") {
      const wasKnown = this.tabs.has(data.tabId);
      applyPrincipalTabPresenceMessage(this.tabs, data);
      if (!wasKnown && data.tabId !== this.tabId) this.sendPing();
      this.knownLeaderId = resolvePrincipalLeaderClaim(
        this.tabId,
        this.isLeader,
        this.knownLeaderId,
        data.tabId,
        data.isLeader === true,
      );
      this.runElection();
      if (!wasKnown && data.tabId !== this.tabId && this.isLeader) {
        this.handlers.onNewFollower?.();
      }
      return;
    }

    if (data.type === "tab-leave" || data.type === "leader-resign") {
      applyPrincipalTabPresenceMessage(this.tabs, data);
      this.handlers.onTabGone?.(data.tabId);
      if (this.knownLeaderId === data.tabId) {
        this.knownLeaderId = null;
      }
      this.runElection();
      return;
    }

    if (data.type === "envelope-out") {
      if (data.fromTab === this.tabId) return;
      if (this.isLeader) {
        this.handlers.onEnvelopeFromFollower({
          fromTab: data.fromTab,
          envelope: data.envelope,
          peerId: data.peerId,
          room: data.room,
        });
      }
      return;
    }

    if (data.type === "envelope-in") {
      if (data.fromTab === this.tabId) return;
      if (!this.isLeader) {
        this.handlers.onEnvelopeFromLeader({
          peerId: data.peerId,
          envelope: data.envelope,
          room: data.room,
        });
      }
      return;
    }

    if (data.type === "signal-claims" || data.type === "signal-out") {
      if (data.fromTab !== this.tabId && this.isLeader) this.handlers.onSignalMessage?.(data);
      return;
    }

    if (data.type === "signal-in") {
      if (data.toTab === this.tabId && !this.isLeader) this.handlers.onSignalMessage?.(data);
      return;
    }

    if (data.type === "roster-state") {
      if (data.fromTab === this.tabId) return;
      if (!this.isLeader) {
        this.handlers.onRosterFromLeader({
          peers: data.peers,
          selfPeerId: data.selfPeerId,
          linkedPeerIds: Array.isArray(data.linkedPeerIds)
            ? data.linkedPeerIds.filter((id): id is string => typeof id === "string")
            : undefined,
          targetPeerIds: sanitizeTargetPeerIds(data.targetPeerIds),
          roomFull: data.roomFull === true ? true : undefined,
        });
      }
    }
  }

  private sendPing(): void {
    if (this.departed) return;
    this.tabs.set(this.tabId, {
      tabId: this.tabId,
      visible: this.visible,
      lastSeen: Date.now(),
    });
    this.post({
      type: "tab-ping",
      tabId: this.tabId,
      visible: this.visible,
      at: Date.now(),
      isLeader: this.isLeader,
    });
  }

  private runElection(): void {
    if (this.departed) return;
    if (!this.electionReady && !this.isLeader) {
      // Still listening for peer leader claims before dialing. Electing now
      // would make the sticky `knownLeaderId` a guess from an incomplete tab
      // map (often this tab itself, before any BC delivery), and a later
      // claim from the sitting leader would lose to it when the guess sorts
      // first. During grace `knownLeaderId` is set only by explicit claims.
      return;
    }
    const leaderId = electStickyLeaderTabId(this.tabs, this.knownLeaderId);
    this.knownLeaderId = leaderId;
    const shouldLead = leaderId === this.tabId;

    if (shouldLead && !this.isLeader) {
      this.isLeader = true;
      this.handlers.onBecomeLeader();
      // Announce leadership immediately so late tabs adopt us during their grace.
      this.sendPing();
      return;
    }

    if (!shouldLead && this.isLeader) {
      this.resignLeadership();
    }
    this.checkLeaderAlive();
  }

  private resignLeadership(): void {
    if (!this.isLeader) return;
    this.isLeader = false;
    if (this.knownLeaderId === this.tabId) {
      this.knownLeaderId = null;
    }
    this.post({ type: "leader-resign", tabId: this.tabId, at: Date.now() });
    this.handlers.onResignLeader();
  }

  private post(message: PrincipalTabMessage): void {
    try {
      this.channel?.postMessage(message);
    } catch {
      // Ignore BC post failures — sole-window path still works without peers.
    }
  }
}
