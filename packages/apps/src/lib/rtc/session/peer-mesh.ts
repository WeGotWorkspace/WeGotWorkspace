import { MeshRtcSettings } from "@/lib/rtc/session/mesh-rtc-settings";
import { rtcLog } from "@/lib/rtc/log";
import { applyTurnOnPeerConnection } from "@/lib/rtc/session/apply-turn";
import type { NetClass } from "@/lib/rtc/net-probe";
import { netClassForJoin } from "@/lib/rtc/net-probe-session";
import type { IceOutbound } from "@/lib/rtc/session/ice-batch";
import type { IceRecovery } from "@/lib/rtc/session/ice-recovery";
import type { OfferGate } from "@/lib/rtc/session/offer-gate";
import {
  addPeerRelaySlot,
  bindNetworkRecovery,
  buildMeshConnectivity,
  hostFromSurface,
  stuckPeerRebuilder,
  type MeshSurface,
} from "@/lib/rtc/session/mesh-connectivity";
import { tagLocalCandidate } from "@/lib/rtc/session/link-tag";
import { enqueueMeshJoin } from "@/lib/rtc/session/mesh-join-queue";
import type { MeshRelay } from "@/lib/rtc/session/mesh-relay";
import { piggybackPoll } from "@/lib/rtc/session/send-piggyback";
import {
  applyPeerHint as applyIncomingPeerHint,
  dialRoomPeers as dialListedRoomPeers,
  PRINCIPAL_FAILED_RETRY_MS,
  retryRoomPeer,
  retryRoomPeerConnections as retryUnconnectedRoomPeers,
} from "@/lib/rtc/session/mesh-room-dial";
import type { MeshRoomDial } from "@/lib/rtc/session/mesh-room-dial";
import { collapseStaleIdentityPeers } from "@/lib/rtc/session/stale-identity-peers";
import type { HttpSignalingPollResult } from "@/lib/rtc/signaling/http-client";
import type { RelayReason } from "@/lib/rtc/session/relay-request";
import { RoomRelayCredential } from "@/lib/rtc/session/room-relay-credential";
import { MeshPeerDialer } from "@/lib/rtc/session/mesh-peer-dialer";
import { MeshPeerRegistry, type MeshPeerEntry } from "@/lib/rtc/session/mesh-peer-registry";
import { MeshPollLoop } from "@/lib/rtc/session/mesh-poll-loop";
import {
  acceptMeshAnswer,
  acceptMeshIce,
  acceptMeshOffer,
  type MeshSdpExchange,
} from "@/lib/rtc/session/mesh-sdp-exchange";
import { MeshSignalInbox } from "@/lib/rtc/session/mesh-signal-inbox";
import { isInvalidPeerError, isUnknownPeerError } from "@/lib/rtc/session/mesh-signal-errors";
import { wirePeerConnectionListeners } from "@/lib/rtc/session/peer-connection-listeners";
import { PeerLinkSignal } from "@/lib/rtc/session/peer-link-signal";
import {
  defaultVisibilityPort,
  type InitiatorRule,
  type RtcMeshJoinResult,
  type RtcMeshVisibilityPort,
  type RtcPeerMeshOptions,
  type RtcPeerMeshPorts,
} from "@/lib/rtc/session/peer-mesh-options";
import type { MeshPollCadenceSnapshot } from "@/lib/rtc/session/poll-cadence";
import { RosterPeerClock } from "@/lib/rtc/session/roster-peer-clock";
import { toSessionDescriptionPayload } from "@/lib/rtc/session/sdp";
import {
  DEFAULT_RTC_POLL_INTERVALS,
  type RtcLinkState,
  type RtcPeerDescriptor,
  type TurnCredentials,
} from "@/lib/rtc/types";

export type { InitiatorRule, RtcMeshVisibilityPort, RtcPeerMeshOptions, RtcPeerMeshPorts };

export class RtcPeerMesh {
  private myId: string | null = null;

  private myName = "";

  private sessionKey: string | null = null;

  private lastRosterSig: string | null = null;

  private lastRoomPeers: RtcPeerDescriptor[] = [];

  private readonly rosterClock = new RosterPeerClock();

  private readonly droppedGhostIds = new Set<string>();

  private readonly peers: MeshPeerRegistry;

  private readonly dialer: MeshPeerDialer;

  private readonly inbox: MeshSignalInbox;

  private readonly pollLoop: MeshPollLoop;

  private readonly linkSignal: PeerLinkSignal | null;

  private rejoinInFlight = false;

  /**
   * Bumped on every join and leave. An in-flight join from a StrictMode
   * cleanup must not dial after `leave` has moved the epoch.
   */
  private sessionEpoch = 0;
  private leaveEpoch = 0;
  private activeEpoch = 0;

  private localNet: NetClass | undefined;
  private iceOut: IceOutbound | null = null;
  private meshRelay: MeshRelay | null = null;
  private readonly roomRelay = new RoomRelayCredential({
    shared: () => this.meshRelay?.issuedCredentials() ?? null,
  });
  private recovery: IceRecovery | null = null;
  private offerGate: OfferGate | null = null;
  private networkUnsubscribe: (() => void) | null = null;

  private readonly scheduleTimeout: typeof setTimeout;
  private readonly cancelTimeout: typeof clearTimeout;
  private readonly visibility: RtcMeshVisibilityPort | null;
  private visibilityUnsubscribe: (() => void) | null = null;
  private readonly settings: MeshRtcSettings;
  private readonly options: RtcPeerMeshOptions;

  constructor(options: RtcPeerMeshOptions) {
    this.options = options;
    this.settings = new MeshRtcSettings({
      channel: options.channel,
      initial: options.rtcSettings,
      refresh: options.refreshRtcSettings,
      onApplied: options.onRtcSettings,
      log: (event, details) => this.log(event, details),
    });
    this.peers = new MeshPeerRegistry(options.binding, (remoteId, error) => {
      const message = error instanceof Error ? error.message : String(error);
      this.log("send-failed", { remoteId, message });
      options.onSendFailed?.(remoteId);
    });
    this.dialer = new MeshPeerDialer({
      channel: options.channel,
      rtcSettings: () => this.settings.current(),
      binding: options.binding,
      iceCandidatePoolSize: options.iceCandidatePoolSize,
      peers: this.peers,
      createPeerConnection:
        options.ports?.createPeerConnection ?? ((config) => new RTCPeerConnection(config)),
      localPeerId: () => this.myId,
      isInitiator: (remoteId) => this.isInitiator(remoteId),
      log: (event, details) => this.log(event, details),
      formatOutbound: (description) => this.formatOutbound(description),
      sendSignal: (to, type, payload) => this.sendSignal(to, type, payload),
      onRemoteSignalError: (remoteId, error) => this.handleRemoteSignalError(remoteId, error),
      removePeer: (remoteId) => this.removePeer(remoteId),
      wirePeerConnection: (remoteId, entry) => this.wirePcEvents(remoteId, entry),
      mayReplaceFailed: (remoteId) => this.offerGate?.ready(remoteId) ?? true,
      meetEvents: this.options,
    });
    this.inbox = new MeshSignalInbox({
      shouldAcceptOffer: options.shouldAcceptOffer,
      noteOffer: (from) => this.linkSignal?.noteHttpOffer(from),
      handleOffer: (from, peerName, payload) =>
        acceptMeshOffer(this.sdpExchange(), from, peerName, payload),
      handleAnswer: (from, payload) => acceptMeshAnswer(this.sdpExchange(), from, payload),
      handleIce: (from, payload) => acceptMeshIce(this.sdpExchange(), from, payload),
      handleBye: async (from) => this.removePeer(from, "bye"),
      handleRelayHint: () => this.schedulePoll(false),
      log: (event, details) => this.log(event, details),
    });
    this.scheduleTimeout = options.ports?.setTimeout ?? setTimeout.bind(globalThis);
    this.cancelTimeout = options.ports?.clearTimeout ?? clearTimeout.bind(globalThis);
    this.visibility = options.ports?.visibility ?? defaultVisibilityPort();
    this.pollLoop = new MeshPollLoop({
      myId: () => this.myId,
      poll: (input) => options.signaling.poll(input),
      pollInput: () => ({
        room: options.room,
        since: this.inbox.cursor(),
        sig: this.lastRosterSig ?? undefined,
        sessionKey: this.sessionKey ?? undefined,
      }),
      setRosterSig: (sig) => {
        this.lastRosterSig = sig;
      },
      onPoll: (data) => this.onPoll(data),
      pollIntervals: () => this.options.pollIntervals ?? DEFAULT_RTC_POLL_INTERVALS,
      cadence: () => this.pollCadenceSnapshot(),
      onPollRoundTrip: () => this.linkSignal?.onPollCycle(),
      onPollRecovered: () => this.recovery?.onSignalingBack(this.peers.ids()),
      health: () => this.offerGate,
      shouldRecover: (error) => Boolean(options.recoverOnUnknownPeer && isUnknownPeerError(error)),
      recover: () => this.recoverUnknownPeer(),
      onPollError: options.onPollError,
      isVisible: () => this.visibility?.getState() === "visible",
      log: (event, details) => this.log(event, details),
      scheduleTimeout: this.scheduleTimeout,
      cancelTimeout: this.cancelTimeout,
    });
    this.linkSignal = options.peerLinks
      ? new PeerLinkSignal(
          {
            ...this.surface(),
            exchange: () => this.sdpExchange(),
            signalsEnabled: () => this.rtcSignalsEnabled(),
            onLinkAnswer: (id) => this.recovery?.onWaitShortened(id),
          },
          options.peerLinks,
        )
      : null;
  }

  private log(event: string, details?: unknown): void {
    rtcLog({ channel: this.options.channel, peerId: this.myId }, event, details);
  }

  isInitiator(remoteId: string): boolean {
    if (!this.myId) return false;
    const rule = this.options.initiatorRule ?? "lowerId";
    return rule === "lowerId" ? this.myId < remoteId : this.myId > remoteId;
  }

  private formatInbound(payload: unknown, type: RTCSdpType): RTCSessionDescriptionInit | null {
    const format = this.options.formatInboundDescription ?? toSessionDescriptionPayload;
    return format(payload, type);
  }

  private formatOutbound(description: RTCSessionDescriptionInit): RTCSessionDescriptionInit {
    return this.options.formatOutboundDescription?.(description) ?? description;
  }

  getMyId(): string | null {
    return this.myId;
  }

  getRoomPeers(): RtcPeerDescriptor[] {
    return this.lastRoomPeers;
  }

  getPeerLinkStates(): Array<RtcPeerDescriptor & { link: RtcLinkState }> {
    return this.lastRoomPeers.map((peer) => ({
      ...peer,
      link: this.peers.linkStateOf(peer.id) ?? "connecting",
    }));
  }

  getPeerConnection(remoteId: string): RTCPeerConnection | null {
    return this.peers.peerConnection(remoteId);
  }

  getDataChannel(remoteId: string): RTCDataChannel | null {
    return this.peers.dataChannel(remoteId);
  }

  getRemoteStream(remoteId: string): MediaStream | null {
    return this.peers.remoteStream(remoteId);
  }

  getPeerIds(): string[] {
    return this.peers.ids();
  }

  linkCount(): number {
    return this.peers.linkCount();
  }

  broadcastJson(message: unknown, payload?: Uint8Array): void {
    this.peers.broadcastJson(message, payload);
  }

  sendJsonTo(remoteId: string, message: unknown, payload?: Uint8Array): void {
    this.peers.sendJsonTo(remoteId, message, payload);
  }

  private handleRemoteSignalError(remoteId: string, error: unknown): void {
    if (this.options.recoverOnUnknownPeer && isUnknownPeerError(error)) {
      void this.recoverUnknownPeer();
      return;
    }
    if (!isInvalidPeerError(error)) return;
    this.droppedGhostIds.add(remoteId);
    this.removePeer(remoteId, "roster");
    this.log("peer-skipped", { remoteId, reason: "invalid-peer-signal" });
  }

  /** Linked through another channel: collab reuse, or signaling carried by a presence link. */
  private readonly linkedElsewhere = (id: string): boolean =>
    this.options.linkedElsewhere?.(id) === true || this.linkSignal?.carries(id) === true;

  private notifyLinkChange(): void {
    const linked = (id: string) =>
      this.peers.linkStateOf(id) === "connected" || this.linkedElsewhere(id);
    const ids = this.lastRoomPeers.map((peer) => peer.id);
    if (this.rosterClock.noteLinks(ids, linked)) this.schedulePoll(false);
    this.options.onLinkChange?.();
  }

  private async sendSignal(to: string, type: string, payload: unknown): Promise<void> {
    if (!this.myId) return;
    const viaLink = this.linkSignal?.trySend(to, type, payload) === true;
    const response = viaLink
      ? null
      : await this.options.signaling.send({
          room: this.options.room,
          from: this.myId,
          to,
          type,
          payload,
          sessionKey: this.sessionKey ?? undefined,
        });
    if (!viaLink) this.pollLoop.onSendOk();
    if (type === "offer" || type === "answer") this.recovery?.onSignaled(to);
    const piggy = piggybackPoll(response);
    if (!piggy || piggy.messages.length === 0) return;
    await this.onPoll(piggy);
  }

  kickPoll(): void {
    this.pollLoop.kick();
  }

  /** Collab mailbox send (`yjs` / `yjs-sv`). Piggybacked rows still hit the poll. */
  sendMailbox(to: string, type: string, payload: unknown): Promise<void> {
    return this.sendSignal(to, type, payload);
  }

  localNetClass(): NetClass | undefined {
    return this.localNet;
  }

  /**
   * Put just-in-time TURN on the existing connection and dial again. Docs calls
   * this after `requestRelay` returns credentials; Meet keeps its own timer.
   */
  retryPeerWithRelay(remoteId: string, turn: TurnCredentials): void {
    const pc = this.peers.peerConnection(remoteId);
    if (pc) {
      applyTurnOnPeerConnection(
        pc,
        this.settings.current(),
        turn,
        this.options.iceCandidatePoolSize,
      );
    }
    this.retryRoomPeerConnections();
  }

  /** Docs relay ask. Reuses the precheck credential and shares a mint in flight. */
  postRelay(body: {
    target: string;
    reason: RelayReason;
    net?: NetClass;
  }): Promise<{ turn: TurnCredentials }> {
    const peerId = this.myId;
    if (!peerId) return Promise.reject(new Error("not_joined"));
    return this.roomRelay.request(() =>
      this.options.signaling.relay({
        room: this.options.room,
        peerId,
        target: body.target,
        reason: body.reason,
        net: body.net,
        sessionKey: this.sessionKey ?? undefined,
      }),
    );
  }

  private removePeer(remoteId: string, reason: "bye" | "roster" | "local" = "local"): void {
    this.iceOut?.drop(remoteId);
    this.recovery?.forget(remoteId, reason !== "local");
    const name = this.peers.close(remoteId);
    if (name === null) return;
    this.log("peer-removed", { remoteId, reason });
    if (reason !== "local") {
      this.options.onPeerRemoved?.(remoteId, name, reason);
    }
    this.notifyLinkChange();
  }

  private wirePcEvents(remoteId: string, entry: MeshPeerEntry): void {
    wirePeerConnectionListeners(remoteId, entry, {
      channel: this.options.channel,
      localPeerId: () => this.myId,
      log: (event, details) => this.log(event, details),
      sendIceCandidate: (id, candidate) => {
        this.ensureConnectivity();
        this.iceOut?.note(id, tagLocalCandidate(entry, candidate));
      },
      onConnected: (id) => {
        this.recovery?.onConnected(id);
        this.options.onPeerConnected?.(id);
      },
      onIceState: (id, state) => {
        if (state === "disconnected") this.recovery?.onDisconnected(id);
        if (state === "connected" || state === "completed") this.recovery?.onConnected(id);
      },
      onFailure: (id) => this.recovery?.onFailed(id),
      onLinkChange: () => this.notifyLinkChange(),
    });
  }

  private sdpExchange(): MeshSdpExchange {
    return {
      getPeer: (id) => this.peers.get(id),
      createEntry: (id, name, initiator) => this.dialer.createEntry(id, name, initiator),
      needsRelayCredentials: () => this.dialer.needsRelayCredentials(),
      prepareRelay: () => this.prepareRelay(),
      formatInbound: (payload, fallbackType) => this.formatInbound(payload, fallbackType),
      formatOutbound: (description) => this.formatOutbound(description),
      sendSignal: (to, type, payload) => this.sendSignal(to, type, payload),
      onSignalError: (id, error) => this.handleRemoteSignalError(id, error),
      onSignaled: (id) => this.recovery?.onSignaled(id),
      dropPeer: (id) => this.removePeer(id),
      rebuildPeer: stuckPeerRebuilder(this.surface()),
      prepareAnswer: (pc) => this.peers.prepareAnswer(pc),
      log: (event, details) => this.log(event, details),
    };
  }

  private rtcSignalsEnabled(): boolean {
    return this.options.shouldHandleRtcSignals?.() ?? true;
  }

  private handleConnectionFailed(remoteId: string, entry: MeshPeerEntry): void {
    if (this.options.channel === "principal") {
      this.removePeer(remoteId, "roster");
      this.log("peer-skipped", { remoteId, reason: "connect-failed" });
      this.scheduleTimeout(() => this.retryPeerConnection(remoteId), PRINCIPAL_FAILED_RETRY_MS);
    }
    this.options.onConnectionFailed?.(remoteId, entry.name);
  }

  /**
   * No channel collapses peers by user any more. The server evicts a reloaded
   * tab by browser id, and two browsers of one user are both live.
   */
  private collapseIdentityOnPoll(): boolean {
    return false;
  }

  private async onPoll(data: HttpSignalingPollResult): Promise<void> {
    if (this.activeEpoch !== this.sessionEpoch) return;
    const messages = this.inbox.claim(data.messages);
    if (data.messages.length > 0 && messages.length === 0) return;
    data = { ...data, messages };
    const rawIds = new Set(data.peers.map((peer) => peer.id));
    for (const id of [...this.droppedGhostIds]) {
      if (!rawIds.has(id)) this.droppedGhostIds.delete(id);
    }
    const others = data.peers.filter(
      (peer) => peer.id !== this.myId && !this.droppedGhostIds.has(peer.id),
    );
    const collapsed = this.collapseIdentityOnPoll()
      ? collapseStaleIdentityPeers(this.lastRoomPeers, others, true)
      : { keep: others, staleIds: [] as string[] };
    for (const staleId of collapsed.staleIds) this.droppedGhostIds.add(staleId);
    const pollData = { ...data, peers: collapsed.keep };
    if (collapsed.staleIds.length > 0) {
      this.log("roster-ghost-dropped", { staleIds: collapsed.staleIds });
      for (const staleId of collapsed.staleIds) this.removePeer(staleId, "roster");
    }
    this.log("roster-snapshot", {
      peers: collapsed.keep.map((peer) => ({ id: peer.id, name: peer.name, user: peer.user })),
    });

    await this.options.onPollData?.(pollData);

    const roomIds = new Set(data.peers.map((peer) => peer.id));
    this.lastRoomPeers = collapsed.keep;
    this.rosterClock.noteRoster(collapsed.keep.map((peer) => peer.id));
    this.linkSignal?.onRoster();

    if (this.rtcSignalsEnabled()) {
      this.dialRoomPeers();
      for (const id of this.peers.ids()) {
        if (!roomIds.has(id)) this.removePeer(id, "roster");
      }
    }

    if (this.rtcSignalsEnabled()) {
      await this.inbox.applySignals(data);
    }
    // Ack last, and for every row: a lobby guest handles no RTC signals but must
    // still move its cursor, or the server keeps resending its `admit`.
    this.inbox.ack(data.messages);
    this.notifyLinkChange();
  }

  private roomDial(): MeshRoomDial {
    return {
      myId: this.myId,
      principal: this.options.channel === "principal",
      roomPeers: this.lastRoomPeers,
      droppedGhostIds: this.droppedGhostIds,
      hasPeer: (id) => this.peers.has(id),
      peerIds: () => this.peers.ids(),
      linkStateOf: (id) => this.peers.linkStateOf(id),
      shouldConnectToPeer: this.options.shouldConnectToPeer,
      isInitiator: (id) => this.isInitiator(id),
      rtcSignalsEnabled: () => this.rtcSignalsEnabled(),
      allowNameFallback: this.collapseIdentityOnPoll(),
      rememberCaps: (id, caps) => this.peers.rememberCaps(id, caps),
      connectTo: (id, name) => this.dialer.connectTo(id, name),
      log: (event, details) => this.log(event, details),
      kickPoll: () => this.kickPoll(),
      notifyLinkChange: () => this.notifyLinkChange(),
    };
  }

  /** Dial everyone on the fresh roster, respecting the principal per-poll dial cap. */
  private dialRoomPeers(): void {
    dialListedRoomPeers(this.roomDial());
  }

  private pollCadenceSnapshot(): MeshPollCadenceSnapshot {
    return {
      channel: this.options.channel,
      bindingKind: this.options.binding?.kind ?? null,
      rtcSignalsEnabled: this.rtcSignalsEnabled(),
      roomPeers: this.lastRoomPeers,
      linkStateOf: (peerId) => this.peers.linkStateOf(peerId),
      hidden: this.visibility?.getState() === "hidden",
      peerConnectionCount: this.peers.size,
      ...this.rosterClock.cadenceHooks(),
      linkedElsewhere: this.linkedElsewhere,
    };
  }

  private schedulePoll(steady = false): void {
    this.pollLoop.schedule(steady);
  }

  stopPolling(): void {
    this.pollLoop.stop();
  }

  /**
   * Tear down an in-flight collab ICE handshake when principal reuse wins for
   * the same remote. Does not invoke `onPeerRemoved` — the peer was never live.
   */
  abortPeerConnection(remoteId: string): void {
    if (!this.peers.has(remoteId)) return;
    this.log("reuse-fresh-ice-abort", { remoteId });
    this.removePeer(remoteId, "local");
  }

  /**
   * Re-dial room peers after a collab reuse path ends (principal DC gone /
   * ack timeout). Poll may return 204 while the roster is unchanged, so this
   * must not wait for the next poll cycle.
   */
  retryRoomPeerConnections(): void {
    if (this.activeEpoch !== this.sessionEpoch) return;
    retryUnconnectedRoomPeers(this.roomDial());
  }

  /** Re-dial one roster peer. Connected peers are left untouched. */
  retryPeerConnection(remoteId: string): void {
    retryRoomPeer(this.roomDial(), remoteId);
  }

  /**
   * Gossip hint received from an already-connected peer: another peer joined
   * the room. Dial unknown peers where the local side is the initiator; for
   * the rest, reschedule an immediate poll so their offer is picked up without
   * waiting out the idle poll interval. Purely additive — the roster poll
   * remains the source of truth and a lost hint costs nothing.
   */
  applyPeerHint(peers: RtcPeerDescriptor[]): void {
    applyIncomingPeerHint(this.roomDial(), peers);
  }

  async recoverUnknownPeer(): Promise<void> {
    if (!this.options.recoverOnUnknownPeer || this.rejoinInFlight || !this.myName.trim()) return;
    this.rejoinInFlight = true;
    const previousPeerId = this.myId;
    this.log("peer-recover-start", { previousPeerId });
    try {
      for (const id of this.peers.ids()) this.removePeer(id);
      this.myId = null;
      this.inbox.reset();
      this.lastRosterSig = null;
      const joined = await this.signalingJoin(previousPeerId ?? undefined);
      this.myId = joined.peerId ?? previousPeerId ?? null;
      // The poll that hit the unknown peer found no id to schedule with; the
      // new id must reach the push heartbeat header (#2287) and the poll timer.
      this.schedulePoll();
      await this.adoptSessionKey(joined.sessionKey);
      await this.prepareRelay();
      await this.onPoll({ peers: joined.peers, messages: [], ticket: joined.ticket });
      this.log("peer-recover-success", { previousPeerId, peerId: this.myId });
    } catch (error) {
      this.log("peer-recover-error", { previousPeerId, error });
      this.options.onUnknownPeer?.();
    } finally {
      this.rejoinInFlight = false;
    }
  }

  join(input: { name: string; peerId?: string }): Promise<RtcMeshJoinResult> {
    const key = `${this.options.channel}\0${this.options.room}`;
    const queuedLeaveEpoch = this.leaveEpoch;
    return enqueueMeshJoin(key, () => this.joinSerialized(input, queuedLeaveEpoch));
  }

  private async joinSerialized(
    input: { name: string; peerId?: string },
    queuedLeaveEpoch: number,
  ): Promise<RtcMeshJoinResult> {
    if (queuedLeaveEpoch !== this.leaveEpoch) return { peerId: "", peers: [], superseded: true };
    this.myName = input.name.trim();
    if (!this.myName) throw new Error("Display name is required");
    const epoch = ++this.sessionEpoch;
    this.activeEpoch = epoch;
    this.log("join-request", { room: this.options.room, name: this.myName });
    const joined = await this.signalingJoin(input.peerId);
    if (epoch !== this.sessionEpoch) {
      const peerId = joined.peerId ?? input.peerId;
      if (peerId) {
        try {
          await this.options.signaling.leave({
            room: this.options.room,
            peerId,
            sessionKey: joined.sessionKey ?? undefined,
          });
        } catch {
          // The next join must not overlap a peer this attempt already created.
        }
      }
      return { peerId: peerId ?? "", peers: [], superseded: true };
    }
    this.myId = joined.peerId ?? input.peerId ?? null;
    if (!this.myId) throw new Error("Signaling join did not return peerId");
    await this.adoptSessionKey(joined.sessionKey);
    await this.prepareRelay();
    if (epoch !== this.sessionEpoch) return { peerId: this.myId, peers: [], superseded: true };
    this.lastRosterSig = null;
    this.log("join-response", {
      peerId: this.myId,
      roster: joined.peers.map((peer) => ({ id: peer.id, name: peer.name, user: peer.user })),
    });
    this.visibilityUnsubscribe ??=
      this.visibility?.subscribe(() => this.pollLoop.onVisibilityChange()) ?? null;
    this.linkSignal?.start();
    this.schedulePoll();
    await this.onPoll({ peers: joined.peers, messages: [], ticket: joined.ticket });
    this.installNetworkRecovery();
    return {
      peerId: this.myId,
      peers: joined.peers,
      sessionKey: joined.sessionKey,
      limits: joined.rtc,
      ticket: joined.ticket,
    };
  }

  private async signalingJoin(peerId?: string) {
    this.ensureConnectivity();
    const net =
      this.options.channel === "meet" || this.options.channel === "collab"
        ? await netClassForJoin(this.settings.current())
        : undefined;
    if (net) this.localNet = net;
    return this.options.signaling.join({
      room: this.options.room,
      name: this.myName,
      peerId,
      sessionKey: this.sessionKey ?? undefined,
      net,
    });
  }

  private async prepareRelay(): Promise<void> {
    await this.meshRelay?.beforeDial();
    this.dialer.setTurn(this.meshRelay?.credentials() ?? null);
  }

  private surface(): MeshSurface {
    return {
      options: this.options,
      scheduleTimeout: this.scheduleTimeout,
      cancelTimeout: this.cancelTimeout,
      getMyId: () => this.myId,
      getLocalNet: () => this.localNet,
      setLocalNet: (net) => {
        this.localNet = net;
      },
      getRoomPeers: () => this.lastRoomPeers,
      peerEntry: (id) => this.peers.get(id),
      peerIds: () => this.peers.ids(),
      peerConnection: (id) => this.peers.peerConnection(id),
      isInitiator: (id) => this.isInitiator(id),
      sendSignal: (to, type, payload) => this.sendSignal(to, type, payload),
      onSignalError: (id, error) => this.handleRemoteSignalError(id, error),
      formatOutbound: (description) => this.formatOutbound(description),
      setTurn: (turn) => this.dialer.setTurn(turn),
      restartWithRelay: (id, entry) => this.dialer.restartWithRelay(id, entry),
      onGiveUp: (id, entry) => this.handleConnectionFailed(id, entry),
      relayWaitMs: (id) => this.linkSignal?.relayWaitMs(id),
      removePeer: (id) => this.removePeer(id),
      connectTo: (id, name) => this.dialer.connectTo(id, name),
      dialClock: {
        noteFailedDial: (id, count) => {
          this.rosterClock.noteFailedDial(id, count);
          this.options.onDialFailed?.(id, count);
        },
        noteDialOk: (id) => {
          this.rosterClock.noteDialOk(id);
          this.options.onDialOk?.(id);
        },
      },
      kickPoll: () => this.kickPoll(),
      log: (event, details) => this.log(event, details),
      sessionKey: () => this.sessionKey,
      rtcSettings: () => this.settings.current(),
    };
  }

  private ensureConnectivity(): void {
    if (this.iceOut) return;
    const built = buildMeshConnectivity(hostFromSurface(this.surface()));
    this.iceOut = built.iceOut;
    this.meshRelay = built.relay;
    this.recovery = built.recovery;
    this.offerGate = built.gate;
  }

  private installNetworkRecovery(): void {
    if (this.networkUnsubscribe || !this.recovery) return;
    this.networkUnsubscribe = bindNetworkRecovery(hostFromSurface(this.surface()), this.recovery);
  }

  private async adoptSessionKey(sessionKey: string | null | undefined): Promise<void> {
    if (typeof sessionKey !== "string") return;
    this.sessionKey = sessionKey;
    await this.settings.adoptSessionKey(sessionKey);
  }

  getSessionKey(): string | null {
    return this.sessionKey;
  }

  getMyName(): string {
    return this.myName;
  }

  async updateJoinName(name: string): Promise<void> {
    const trimmed = name.trim();
    if (!trimmed || !this.myId) return;
    this.myName = trimmed;
    const joined = await this.signalingJoin(this.myId);
    await this.adoptSessionKey(joined.sessionKey);
    // Admit drops the knocker name. Mint force-relay TURN now, before this
    // poll creates the first peer connection. A lobby precheck was denied.
    await this.prepareRelay();
    await this.onPoll({ peers: joined.peers, messages: [], ticket: joined.ticket });
  }

  async sendByeToAll(): Promise<void> {
    for (const remoteId of this.peers.ids()) {
      try {
        await this.sendSignal(remoteId, "bye", null);
      } catch {
        // Best-effort bye while leaving.
      }
    }
  }

  async replaceAudioTrack(track: MediaStreamTrack): Promise<void> {
    await this.peers.replaceSenderTrack("audio", track);
  }

  async replaceVideoTrack(track: MediaStreamTrack): Promise<void> {
    await this.peers.replaceSenderTrack("video", track);
  }

  /** Relay slot (#2562): offering side adds it with one re-offer; resolves its mid or null. */
  addRelaySlot(remoteId: string): Promise<string | null> {
    return addPeerRelaySlot(hostFromSurface(this.surface()), remoteId);
  }

  async leave(): Promise<void> {
    this.leaveEpoch += 1;
    this.sessionEpoch += 1;
    this.stopPolling();
    this.pollLoop.release();
    this.networkUnsubscribe?.();
    this.networkUnsubscribe = null;
    this.meshRelay?.dispose();
    this.iceOut?.dispose();
    this.recovery?.dispose();
    this.visibilityUnsubscribe?.();
    this.visibilityUnsubscribe = null;
    this.linkSignal?.stop();
    const peerId = this.myId;
    const sessionKey = this.sessionKey;
    this.myId = null;
    if (peerId) {
      try {
        await this.options.signaling.leave({
          room: this.options.room,
          peerId,
          sessionKey: sessionKey ?? undefined,
        });
      } catch {
        // Ignore leave failures during cleanup.
      }
    }
    for (const id of this.peers.ids()) this.removePeer(id);
    this.myName = "";
    this.sessionKey = null;
    this.inbox.reset();
    this.lastRosterSig = null;
    this.lastRoomPeers = [];
    this.rosterClock.reset();
    this.droppedGhostIds.clear();
  }
}
