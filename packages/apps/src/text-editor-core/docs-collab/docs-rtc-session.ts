import { applyRtcDebugOverrides } from "@/lib/rtc/force-relay";
import { rtcLog } from "@/lib/rtc/log";
import { peekNetClass } from "@/lib/rtc/net-probe";
import { createDataBinding } from "@/lib/rtc/session/bindings";
import { createRtcSession } from "@/lib/rtc/session/create-rtc-session";
import type { RtcPeerMesh } from "@/lib/rtc/session/peer-mesh";
import {
  getPrincipalLinkRegistry,
  type PrincipalLinkRegistry,
} from "@/lib/rtc/session/principal-link-registry";
import { needsRelayPrecheck } from "@/lib/rtc/session/relay-policy";
import { requestRelay, type RelayRequestOutcome } from "@/lib/rtc/session/relay-request";
import {
  DEFAULT_RTC_POLL_INTERVALS,
  type RtcPeerDescriptor,
  type RtcPollIntervals,
  type RtcSettings,
} from "@/lib/rtc/types";
import type { PublishedCollabTicket } from "@/lib/api/wgw/rtc";
import {
  type DocsCollabAccess,
  DocsCollabRosterTrust,
  docsCollabAccessMayBroadcast,
} from "@/text-editor-core/docs-collab/docs-collab-access";
import {
  DocsCollabHttpSync,
  type DocsHttpMailboxMessage,
} from "@/text-editor-core/docs-collab/docs-collab-http-sync";
import {
  collabChannelParts,
  collabMessageFromChannel,
} from "@/text-editor-core/docs-collab/docs-collab-channel";
import {
  encodeOwnDeleteSetStep2,
  encodeSyncStep1,
  encodeUpdateBroadcast,
  isDocumentBearingSyncMessage,
  SYNC_UPDATE,
} from "@/text-editor-core/docs-collab/docs-collab-mesh-sync";
import { DocsCollabMeshStateCheck } from "@/text-editor-core/docs-collab/docs-collab-mesh-state-check";
import { httpFallbackPollDelayMs } from "@/text-editor-core/docs-collab/docs-collab-http-poll-cadence";
import type { YjsHttpPollMode } from "@/text-editor-core/docs-collab/docs-collab-http-wire";
import { DocsCollabPrincipalReuse } from "@/text-editor-core/docs-collab/docs-collab-principal-reuse";
import type {
  DocsCollabMeshMessage,
  DocsCollabMeshPeer,
  DocsCollabMeshPeerStatus,
} from "@/text-editor-core/docs-collab/docs-collab-types";
import {
  createCollabTicketKeyCache,
  decodeCollabTicketPayload,
  type DocsCollabTicketJwk,
} from "@/text-editor-core/docs-collab/docs-collab-ticket";
import { collabErrorStatus } from "@/lib/collab/docs-collab-utils";

const DC_LABEL = "collab";

function hexBytes(bytes: Uint8Array, start: number, end: number): string {
  let out = "";
  for (let i = start; i < end; i += 1) {
    out += (bytes[i]! & 0xff).toString(16).padStart(2, "0");
  }
  return out;
}

/**
 * First and last 8 bytes of the raw tail, so a send and its receive match
 * without putting anything new on the wire. Shorter payloads are hexed once.
 */
export function tagOf(msg: object): string {
  const raw = "u" in msg ? (msg as { u?: unknown }).u : undefined;
  const bytes = raw instanceof Uint8Array ? raw : undefined;
  if (!bytes || bytes.length === 0) return "";
  if (bytes.length < 16) return hexBytes(bytes, 0, bytes.length);
  return hexBytes(bytes, 0, 8) + hexBytes(bytes, bytes.length - 8, bytes.length);
}

function payloadBytes(msg: DocsCollabMeshMessage): number {
  return msg.type === "sync" || msg.type === "awareness" ? msg.u.byteLength : 0;
}

const liveCollabSessions = new Map<string, Set<DocsRtcSession>>();

type MeshListener = (msg: DocsCollabMeshMessage) => void;

function mailboxMessages(data: unknown): DocsHttpMailboxMessage[] {
  if (!data || typeof data !== "object" || !("messages" in data)) return [];
  const messages = (data as { messages?: unknown }).messages;
  if (!Array.isArray(messages)) return [];
  const rows: DocsHttpMailboxMessage[] = [];
  for (const message of messages) {
    if (!message || typeof message !== "object") continue;
    const row = message as { from?: unknown; type?: unknown; payload?: unknown };
    if (typeof row.from !== "string" || typeof row.type !== "string") continue;
    rows.push({ from: row.from, type: row.type, payload: row.payload });
  }
  return rows;
}

/** Validate a peer-hint payload from the wire; drops malformed entries. */
export function parsePeerHintPeers(value: unknown): DocsCollabMeshPeer[] {
  if (!Array.isArray(value)) return [];
  const peers: DocsCollabMeshPeer[] = [];
  for (const entry of value) {
    if (!entry || typeof entry !== "object") continue;
    const { id, name } = entry as { id?: unknown; name?: unknown };
    if (typeof id !== "string" || id === "" || typeof name !== "string") continue;
    peers.push({ id, name });
  }
  return peers;
}

/** Public JWK from room configuration, or null when the publication is incomplete. */
function collabJwkFromPublication(
  published: PublishedCollabTicket | undefined,
): DocsCollabTicketJwk | null {
  if (!published) return null;
  const { jwk, kid } = published;
  if (jwk.kty !== "EC" || jwk.crv !== "P-384" || jwk.kid !== kid || jwk.x === "" || jwk.y === "") {
    return null;
  }
  return {
    kty: jwk.kty,
    crv: jwk.crv,
    x: jwk.x,
    y: jwk.y,
    kid: jwk.kid,
    alg: jwk.alg,
    use: jwk.use,
  };
}

export type DocsRtcSessionOptions = {
  apiBase: string;
  room: string;
  authToken?: string;
  rtcSettings: RtcSettings;
  /** Public C2 key from room configuration. Absent on older servers. */
  collabTicket?: PublishedCollabTicket;
  /** Injected in tests; the live app uses the suite-level singleton. */
  reuseRegistry?: PrincipalLinkRegistry;
  getYDoc?: () => import("yjs").Doc | null;
  /** When false, outbound Yjs HTTP/mesh document sync stays muted until bootstrap finishes. */
  meshHydrated?: () => boolean;
};

export class DocsRtcSession {
  private readonly room: string;

  private myName = "";

  private readonly listeners = new Set<MeshListener>();

  private readonly knownRosterIds = new Set<string>();

  private loggedFirstSync = false;

  private loggedFirstAwareness = false;

  private readonly mesh: RtcPeerMesh;

  private readonly reuse: DocsCollabPrincipalReuse;

  private readonly principalLinks: PrincipalLinkRegistry;

  /** Collab peer ids that have appeared in a signaling roster while reused. */
  private readonly seenReusedRosterIds = new Set<string>();

  /** Rights the server resolved, for direct data-channel peers and for us. */
  private readonly trust = new DocsCollabRosterTrust();

  private readonly pollIntervals: RtcPollIntervals = {
    connectingMs: DEFAULT_RTC_POLL_INTERVALS.connectingMs,
    steadyMs: DEFAULT_RTC_POLL_INTERVALS.steadyMs,
  };

  private readonly relayReady = new Set<string>();

  private readonly httpOnlyUntilRelay: boolean;

  private rosterPeers: RtcPeerDescriptor[] = [];

  private readonly http: DocsCollabHttpSync | null;

  /** Latest ticket from join or poll, sent on reuse `open` and `ack`. */
  private ownTicket: string | undefined;

  /** Outbound tickets stay off the wire until a published JWK can verify them. */
  private readonly sendTicket: boolean;

  /** Sends our state vector after our updates go quiet, so a peer that missed one catches up. */
  private readonly stateCheck = new DocsCollabMeshStateCheck(() => this.broadcastStateVector());

  constructor(private readonly options: DocsRtcSessionOptions) {
    this.room = options.room;
    const rtcSettings = applyRtcDebugOverrides(options.rtcSettings);
    this.httpOnlyUntilRelay = rtcSettings.forceRelay && !rtcSettings.turnAvailable;
    const binding = createDataBinding({
      label: DC_LABEL,
      onOpen: (remoteId) => {
        rtcLog({ channel: "collab", peerId: this.mesh.getMyId() }, "dc-open", {
          remoteId,
          reused: false,
        });
        this.emit({ type: "dc-open", from: remoteId });
        this.http?.evaluate();
      },
      onMessage: (remoteId, json, payload) => {
        try {
          const parsed = collabMessageFromChannel(json, payload);
          if (!parsed || typeof parsed.type !== "string") return;
          const msg = parsed as DocsCollabMeshMessage;
          rtcLog({ channel: "collab", peerId: this.mesh.getMyId() }, "dc-recv", {
            from: remoteId,
            type: msg.type,
            bytes: payloadBytes(msg),
            tag: tagOf(msg),
          });
          if (msg.type === "peer-hint") {
            this.mesh.applyPeerHint(parsePeerHintPeers(msg.peers));
            return;
          }
          if (msg.type === "sync" && !this.loggedFirstSync) {
            this.loggedFirstSync = true;
            rtcLog({ channel: "collab", peerId: this.mesh.getMyId() }, "first-remote-sync", {
              from: remoteId,
              bytes: msg.u.byteLength,
            });
          }
          if (msg.type === "awareness" && !this.loggedFirstAwareness) {
            this.loggedFirstAwareness = true;
            rtcLog({ channel: "collab", peerId: this.mesh.getMyId() }, "first-remote-awareness", {
              from: remoteId,
            });
          }
          // A direct collab data channel takes its rights from the server
          // roster — the peer's own claim is not part of the message.
          this.emit({
            ...msg,
            from: remoteId,
            trust: {
              user: this.trust.userForPeerId(remoteId),
              access: this.trust.accessForPeerId(remoteId),
            },
          } as DocsCollabMeshMessage);
        } catch {
          // ignore malformed payloads
        }
      },
      onClose: () => this.emit({ type: "link" }),
    });

    const publishedJwk = collabJwkFromPublication(options.collabTicket);
    this.sendTicket = publishedJwk !== null;
    const resolveTicketKey = publishedJwk
      ? createCollabTicketKeyCache(async (kid) => (kid === publishedJwk.kid ? publishedJwk : null))
      : async () => null;
    if (publishedJwk) void resolveTicketKey(publishedJwk.kid);

    this.principalLinks = options.reuseRegistry ?? getPrincipalLinkRegistry();
    this.reuse = new DocsCollabPrincipalReuse({
      room: options.room,
      registry: this.principalLinks,
      getMyCollabPeerId: () => this.mesh.getMyId(),
      getMyName: () => this.myName,
      onDcOpen: (remoteId) => {
        this.emit({ type: "dc-open", from: remoteId });
        this.http?.evaluate();
      },
      onReuseFallback: (id) =>
        id ? this.mesh.retryPeerConnection(id) : this.mesh.retryRoomPeerConnections(),
      onReuseAttached: (remoteId) => {
        if (this.forceRelayTransport()) return;
        this.mesh.abortPeerConnection(remoteId);
      },
      onLinkChange: () => this.emit({ type: "link" }),
      onMessage: (msg) => this.handleReuseMeshMessage(msg),
      onSendFailed: (remoteId) => this.emit({ type: "resync", from: remoteId }),
      resolveTicketKey,
      getOwnTicket: () => (this.sendTicket ? this.ownTicket : undefined),
      requestRosterRefresh: () => this.mesh.kickPoll(),
    });

    this.mesh = createRtcSession({
      channel: "collab",
      room: options.room,
      rtcSettings: applyRtcDebugOverrides(this.options.rtcSettings),
      binding,
      // No candidate pool, as presence and Meet: Chrome sometimes emits pooled
      // candidates with a ufrag no description carries, and a pair that gets
      // only those never completes DTLS (#2981).
      iceCandidatePoolSize: 0,
      pollIntervals: this.pollIntervals,
      signaling: {
        apiBase: options.apiBase,
        getAuth: () => ({ bearerToken: options.authToken }),
      },
      shouldConnectToPeer: (peer) => {
        if (this.forceRelayTransport()) return true;
        if (this.httpOnlyUntilRelay && !this.relayReady.has(peer.id)) return false;
        return !this.reuse.shouldSkipIce(peer);
      },
      // A peer reached over the principal data channel needs no fast poll.
      linkedElsewhere: (peerId) => this.reuse.extraPeers().some((peer) => peer.id === peerId),
      shouldAcceptOffer: (from) => {
        if (this.forceRelayTransport() || !this.reuse.shouldIgnoreOffer(from)) return true;
        this.reuse.reopenAfterIgnoredOffer(from);
        return false;
      },
      // A stale collab offer must not rejoin: that drops the peer id the relay
      // precheck just minted and the next offer is unknown_peer forever.
      recoverOnUnknownPeer: !this.forceRelayTransport(),
      onLinkChange: () => this.emit({ type: "link" }),
      // Contract C2 revocation: the poll re-reads the share grant, so a 403
      // means read access is gone. Drop the reuse links so the other peers
      // stop treating this client as a collaborator, and tell the session.
      onSendFailed: (remoteId) => this.emit({ type: "resync", from: remoteId }),
      onPollError: (error) => {
        if (collabErrorStatus(error) !== 403) return;
        this.trust.forget();
        this.reuse.considerRoster([], this.mesh.getMyId());
        this.emit({ type: "forbidden" });
      },
      onPollData: (data) => {
        this.rosterPeers = data.peers;
        this.trust.remember(data.peers, this.mesh.getMyId());
        this.noteOwnAccessFromPoll(data);
        this.reuse.considerRoster(data.peers, this.mesh.getMyId());
        this.dropStaleReusedPeers(data.peers);
        const added = this.takeNewRosterPeers(data.peers);
        this.gossipNewRosterPeers(added);
        this.wakePrincipalFor(added);
        const messages = mailboxMessages(data);
        this.http?.ingest(messages);
        this.http?.evaluate();
      },
    });
    this.http = options.getYDoc
      ? new DocsCollabHttpSync({
          now: () => Date.now(),
          peers: () => this.httpRoster(),
          webrtcUnavailable: () => this.webrtcUnavailable(),
          send: (to, type, payload) => {
            void this.mesh.sendMailbox(to, type, payload).catch(() => {
              // A refused post usually means a stale roster. Poll now instead of failing loudly.
              this.mesh.kickPoll();
            });
          },
          sendStateVectorOnChannel: (peerId) => this.sendChannelStateVector(peerId),
          requestRelay: (peerId, reason) => this.requestPeerRelay(peerId, reason),
          onRelay: (peerId, _name, outcome) => {
            if (outcome.outcome === "issued") {
              this.relayReady.add(peerId);
              this.mesh.retryPeerWithRelay(peerId, outcome.turn);
            }
          },
          setPollMode: (mode) => this.applyHttpPollMode(mode),
          getYDoc: () => options.getYDoc?.() ?? null,
          trust: (peerId) => ({
            user: this.trust.userForPeerId(peerId),
            access: this.trust.accessForPeerId(peerId),
          }),
          myAccess: () => this.myAccess(),
          meshHydrated: options.meshHydrated,
          // Same shape and trust as a data-channel message, so the listener
          // applies it through the guard and the leader relays it to its tabs.
          deliverRemoteUpdate: (from, update) =>
            this.emit({
              type: "sync",
              u: encodeUpdateBroadcast(update),
              from,
              trust: {
                user: this.trust.userForPeerId(from),
                access: this.trust.accessForPeerId(from),
              },
            }),
        })
      : null;
  }

  /**
   * Join and poll responses carry this client's ticket. The roster omits self,
   * so without this the broadcast mute stays at the default `read` and an
   * editor never puts a document update on the wire. The same string rides
   * on outbound reuse `open` and `ack` once a JWK was published.
   */
  private noteOwnAccessFromPoll(data: { ticket?: string }): void {
    const ticket = data.ticket;
    if (!ticket) return;
    this.ownTicket = ticket;
    const payload = decodeCollabTicketPayload(ticket);
    if (!payload) return;
    const myPeerId = this.mesh.getMyId();
    if (myPeerId && payload.peer !== myPeerId) return;
    this.trust.noteOwnAccess(payload.access);
  }

  /**
   * Debug force-relay: keep a collab peer connection even when principal reuse
   * would otherwise carry the document. The mesh mints TURN before the offer
   * when the server has a relay; without credentials the policy stays `all`.
   */
  private forceRelayTransport(): boolean {
    const settings = applyRtcDebugOverrides(this.options.rtcSettings);
    return settings.forceRelay;
  }

  /**
   * The HTTP fallback carries the document, so its poll is the delivery path:
   * the cap also holds against the idle and hidden-tab backoff.
   */
  private applyHttpPollMode(mode: YjsHttpPollMode): void {
    const intervals = this.pollIntervals;
    if (mode === "off") {
      intervals.steadyMs = DEFAULT_RTC_POLL_INTERVALS.steadyMs;
      delete intervals.maxDelayMs;
      return;
    }
    const delay = httpFallbackPollDelayMs(mode);
    intervals.steadyMs = delay;
    intervals.connectingMs = Math.min(intervals.connectingMs, delay);
    intervals.maxDelayMs = delay;
    if (mode === "fast") this.mesh.kickPoll();
  }

  private webrtcUnavailable(): boolean {
    if (this.httpOnlyUntilRelay) return true;
    return needsRelayPrecheck(this.mesh.localNetClass() ?? peekNetClass() ?? undefined);
  }

  private httpRoster(): Array<{
    id: string;
    name: string;
    caps?: RtcPeerDescriptor["caps"];
    connected: boolean;
  }> {
    const connected = new Set(
      this.getRoomPeerStatuses()
        .filter((peer) => peer.link === "connected")
        .map((peer) => peer.id),
    );
    const mine = this.mesh.getMyId();
    return this.rosterPeers
      .filter((peer) => peer.id !== mine)
      .map((peer) => ({
        id: peer.id,
        name: peer.name,
        caps: peer.caps,
        connected: connected.has(peer.id),
      }));
  }

  private requestPeerRelay(
    peerId: string,
    reason: "timeout" | "refresh" = "timeout",
  ): Promise<RelayRequestOutcome> {
    const peerIdLocal = this.mesh.getMyId();
    if (!peerIdLocal) return Promise.resolve({ outcome: "error", error: "not_joined" });
    const net = this.mesh.localNetClass() ?? peekNetClass() ?? undefined;
    return requestRelay(
      {
        postRelay: (_roomId, body) => this.mesh.postRelay(body),
      },
      {
        roomId: this.options.room,
        peerId: peerIdLocal,
        target: peerId,
        reason,
        ...(net ? { net } : {}),
      },
    );
  }

  private sendChannelStateVector(peerId: string): void {
    const doc = this.options.getYDoc?.();
    if (!doc) return;
    this.sendTo(peerId, { type: "sync", u: encodeSyncStep1(doc) });
  }

  private broadcastStateVector(): void {
    const doc = this.options.getYDoc?.();
    if (!doc) return;
    this.broadcast({ type: "sync", u: encodeSyncStep1(doc) });
    // A step 1 shows only missing structs. A deletion leaves the state vector
    // unchanged, so also send the delete set. A step 2, not an update: an update
    // would re-arm the state check timer.
    this.broadcast({ type: "sync", u: encodeOwnDeleteSetStep2(doc) });
  }

  private emit(msg: DocsCollabMeshMessage): void {
    for (const listener of this.listeners) listener(msg);
  }

  private handleReuseMeshMessage(msg: DocsCollabMeshMessage): void {
    rtcLog({ channel: "collab", peerId: this.mesh.getMyId() }, "dc-recv", {
      from: "from" in msg ? msg.from : undefined,
      type: msg.type,
      bytes: payloadBytes(msg),
      tag: tagOf(msg),
    });
    if (msg.type === "peer-hint") {
      this.mesh.applyPeerHint(parsePeerHintPeers(msg.peers));
      return;
    }
    if (msg.type === "sync" && !this.loggedFirstSync) {
      this.loggedFirstSync = true;
      rtcLog({ channel: "collab", peerId: this.mesh.getMyId() }, "first-remote-sync", {
        from: msg.from,
        bytes: msg.u.byteLength,
        reused: true,
      });
    }
    if (msg.type === "awareness" && !this.loggedFirstAwareness) {
      this.loggedFirstAwareness = true;
      rtcLog({ channel: "collab", peerId: this.mesh.getMyId() }, "first-remote-awareness", {
        from: msg.from,
        reused: true,
      });
    }
    this.emit(msg);
  }

  private dropStaleReusedPeers(rosterPeers: RtcPeerDescriptor[]): void {
    const roomIds = new Set(rosterPeers.map((peer) => peer.id));
    for (const extra of this.reuse.extraPeers()) {
      if (roomIds.has(extra.id)) this.seenReusedRosterIds.add(extra.id);
    }
    for (const id of [...this.seenReusedRosterIds]) {
      if (roomIds.has(id)) continue;
      this.seenReusedRosterIds.delete(id);
      this.reuse.dropPeer(id, true);
    }
  }

  /** Roster peers this poll shows that the previous poll did not. */
  private takeNewRosterPeers(rosterPeers: RtcPeerDescriptor[]): RtcPeerDescriptor[] {
    const myId = this.mesh.getMyId();
    const others = rosterPeers.filter((peer) => peer.id !== myId);
    const added = others.filter((peer) => !this.knownRosterIds.has(peer.id));
    this.knownRosterIds.clear();
    for (const peer of others) this.knownRosterIds.add(peer.id);
    return added;
  }

  /**
   * Gossip discovery send side: when a roster poll reveals peers we have not
   * seen before, forward them over the already-open data channels so connected
   * peers do not wait out their own idle poll cycle. Best effort — peers
   * without an open channel simply rely on their normal poll.
   */
  private gossipNewRosterPeers(added: readonly RtcPeerDescriptor[]): void {
    if (added.length === 0) return;
    this.broadcast({
      type: "peer-hint",
      peers: added.map(({ id, name }) => ({ id, name })),
    });
  }

  /**
   * A new collab peer of a signed-in user is usually a fresh tab. Its principal
   * offer waits for our idle principal poll (20 s), so reuse cannot hit until
   * then. Wake that poll. The registry limits it to once per user per 5 s.
   */
  private wakePrincipalFor(added: readonly RtcPeerDescriptor[]): void {
    for (const peer of added) {
      if (!peer.user || !this.principalLinks.requestPrincipalPoll(peer.user)) continue;
      rtcLog({ channel: "collab", peerId: this.mesh.getMyId() }, "principal-wake", {
        remoteId: peer.id,
        username: peer.user,
      });
    }
  }

  onMessage(listener: MeshListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Drop all message listeners, e.g. when the owning mount lingers the session. */
  clearMessageListeners(): void {
    this.listeners.clear();
  }

  getMyId(): string | null {
    return this.mesh.getMyId();
  }

  getMyName(): string {
    return this.myName;
  }

  getPeerIds(): string[] {
    const ids = new Set(this.mesh.getPeerIds());
    for (const peer of this.reuse.extraPeers()) ids.add(peer.id);
    return [...ids];
  }

  getRoomPeers(): DocsCollabMeshPeer[] {
    const byId = new Map<string, DocsCollabMeshPeer>();
    for (const peer of this.mesh.getRoomPeers()) {
      byId.set(peer.id, { id: peer.id, name: peer.name });
    }
    for (const peer of this.reuse.extraPeers()) {
      if (!byId.has(peer.id)) byId.set(peer.id, peer);
    }
    return [...byId.values()];
  }

  getRoomPeerStatuses(): DocsCollabMeshPeerStatus[] {
    return this.reuse.overlayStatuses(
      this.mesh.getPeerLinkStates().map((peer) => ({
        id: peer.id,
        name: peer.name,
        link: peer.link as DocsCollabMeshPeerStatus["link"],
      })),
    );
  }

  linkCount(): number {
    return this.getRoomPeerStatuses().filter((peer) => peer.link === "connected").length;
  }

  /** Right the server resolved for this client, from its own roster row. */
  myAccess(): DocsCollabAccess {
    return this.trust.myAccess();
  }

  broadcast(msg: DocsCollabMeshMessage): void {
    if (this.isMutedDocumentUpdate(msg)) return;
    rtcLog({ channel: "collab", peerId: this.mesh.getMyId() }, "dc-send", {
      type: msg.type,
      bytes: payloadBytes(msg),
      tag: tagOf(msg),
    });
    this.reuse.broadcast(msg);
    this.sendOnMesh(msg, (header, bytes) => {
      if (bytes) this.mesh.broadcastJson(header, bytes);
      else this.mesh.broadcastJson(header);
    });
    if (msg.type === "sync" && msg.u[0] === SYNC_UPDATE) this.stateCheck.noteUpdateSent();
  }

  sendTo(remoteId: string, msg: DocsCollabMeshMessage): void {
    if (this.isMutedDocumentUpdate(msg, remoteId)) return;
    rtcLog({ channel: "collab", peerId: this.mesh.getMyId() }, "dc-send", {
      type: msg.type,
      bytes: payloadBytes(msg),
      tag: tagOf(msg),
    });
    if (this.reuse.sendTo(remoteId, msg)) return;
    this.sendOnMesh(msg, (header, bytes) => {
      if (bytes) this.mesh.sendJsonTo(remoteId, header, bytes);
      else this.mesh.sendJsonTo(remoteId, header);
    });
  }

  private sendOnMesh(
    msg: DocsCollabMeshMessage,
    send: (header: unknown, bytes?: Uint8Array) => void,
  ): void {
    const wire = collabChannelParts(msg);
    if (wire.bytes) send(wire.header, wire.bytes);
    else send(wire.header);
  }

  /**
   * Transport guard behind the read-only UI: a viewer never puts a document
   * update on the wire, so a tampered client cannot push one either. A sync
   * step 1 still goes out — it only asks for state, which is what a viewer is
   * here for. Awareness and roster gossip flow too; presence is not a change.
   */
  private isMutedDocumentUpdate(msg: DocsCollabMeshMessage, remoteId?: string): boolean {
    if (msg.type !== "sync" || !isDocumentBearingSyncMessage(msg.u)) return false;
    if (docsCollabAccessMayBroadcast(this.trust.myAccess())) return false;
    rtcLog({ channel: "collab", peerId: this.mesh.getMyId() }, "update-not-sent", {
      remoteId: remoteId ?? null,
      access: this.trust.myAccess(),
      reason: "reader",
    });
    return true;
  }

  /** Local Yjs update. Data-channel broadcast stays with the caller. */
  noteLocalUpdate(update: Uint8Array): void {
    if (!docsCollabAccessMayBroadcast(this.trust.myAccess())) return;
    this.http?.noteLocalUpdate(update);
  }

  async join(name: string): Promise<{ peerId: string; peers: DocsCollabMeshPeer[] }> {
    this.myName = name.trim();
    const joined = await this.mesh.join({ name: this.myName });
    if (joined.superseded) return { peerId: "", peers: [] };
    this.noteOwnAccessFromPoll(joined);
    const live = liveCollabSessions.get(this.room) ?? new Set<DocsRtcSession>();
    live.add(this);
    liveCollabSessions.set(this.room, live);
    if (live.size > 1) {
      rtcLog({ channel: "collab", peerId: this.mesh.getMyId() }, "duplicate-session", {
        room: this.room,
        ids: [...live].map((session) => session.mesh.getMyId()),
      });
    }
    this.http?.start();
    return { peerId: joined.peerId, peers: joined.peers };
  }

  async leave(): Promise<void> {
    liveCollabSessions.get(this.room)?.delete(this);
    this.stateCheck.stop();
    this.http?.stop();
    this.reuse.dispose();
    this.seenReusedRosterIds.clear();
    await this.mesh.leave();
    this.myName = "";
  }
}
