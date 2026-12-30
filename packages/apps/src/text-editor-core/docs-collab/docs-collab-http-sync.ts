import * as Y from "yjs";
import type { DocsCollabAccess } from "./docs-collab-access";
import {
  httpFallbackPeers,
  httpFallbackUsesStar,
  relayDuePeers,
  type HttpFallbackPeer,
} from "./docs-collab-http-fallback";
import {
  decodeYjsHttpPayload,
  diffForStateVector,
  encodeYjsHttpPayload,
  splitYjsUpdate,
  YJS_HTTP_ACTIVE_WINDOW_MS,
  YJS_HTTP_BATCH_MS,
  YJS_HTTP_FALLBACK_AFTER_MS,
  YJS_HTTP_RELAY_AFTER_MS,
  YJS_HTTP_RESYNC_MS,
  type YjsHttpPayload,
  type YjsHttpPollMode,
} from "./docs-collab-http-wire";
import { applyGuardedRemoteUpdate } from "./docs-collab-update-guard";
import { MESH_ORIGIN } from "@/lib/collab/docs-collab-utils";
import type { RelayReason, RelayRequestOutcome } from "@/lib/rtc/session/relay-request";
import { canonicalSignal, hasCap } from "@/lib/rtc/signal-names";

/** Most bytes of not-yet-sent local updates kept for a peer that has not appeared. */
const UNSENT_MAX_BYTES = 256 * 1024;

export type DocsHttpRosterPeer = {
  id: string;
  name: string;
  caps?: readonly string[];
  connected: boolean;
};

export type DocsHttpMailboxMessage = {
  from: string;
  type: string;
  payload: unknown;
};

export type DocsCollabHttpSyncPorts = {
  now: () => number;
  peers: () => readonly DocsHttpRosterPeer[];
  /** WebRTC will not open: forced relay with no TURN, or a blocked probe. */
  webrtcUnavailable: () => boolean;
  send: (to: string, type: "yjs" | "yjs_sv", payload: YjsHttpPayload) => void;
  sendStateVectorOnChannel: (peerId: string) => void;
  requestRelay: (peerId: string, reason: "timeout" | "refresh") => Promise<RelayRequestOutcome>;
  onRelay: (peerId: string, name: string, outcome: RelayRequestOutcome) => void;
  /** Fast while edits flow to or from a peer on the HTTP path, idle while it is quiet. */
  setPollMode: (mode: YjsHttpPollMode) => void;
  getYDoc: () => Y.Doc | null;
  trust: (peerId: string) => { access: DocsCollabAccess; user: string };
  /** This client's own right. Only a writer may answer a state vector. */
  myAccess: () => DocsCollabAccess;
  /** False while HTTP / sidecar bootstrap has not hydrated the Y.Doc yet. */
  meshHydrated?: () => boolean;
  /**
   * Hand a remote update to the session's receive path instead of applying it
   * here. That path runs the same guard and also relays to follower tabs.
   */
  deliverRemoteUpdate?: (from: string, update: Uint8Array) => void;
};

/**
 * Per-peer HTTP fallback for Docs. Local updates are batched, remote updates
 * are applied and never re-sent, and a state-vector exchange repairs loss.
 */
export class DocsCollabHttpSync {
  private readonly seenAt = new Map<string, number>();

  private readonly relayRequested = new Set<string>();

  /** Epoch ms when a still-closed channel may ask for a fresh credential. */
  private readonly relayRefreshAt = new Map<string, number>();

  /** Peers that already received a credential, so the next ask is a refresh. */
  private readonly relayIssued = new Set<string>();

  private readonly lastResync = new Map<string, number>();

  private readonly httpSince = new Set<string>();

  private pending: Uint8Array[] = [];

  /**
   * Local updates that found no peer on the HTTP path when they were flushed (a
   * newcomer the roster has not listed yet). A state-vector exchange only pulls, so
   * once that peer is listed the update would wait for the next 30 s resync. It is
   * pushed to the peers that join the HTTP path next instead, then dropped.
   */
  private unsent: Uint8Array[] = [];

  private unsentBytes = 0;

  private flushTimer: ReturnType<typeof setTimeout> | null = null;

  private evaluateTimer: ReturnType<typeof setTimeout> | null = null;

  private resyncTimer: ReturnType<typeof setInterval> | null = null;

  private seq = 0;

  private pollMode: YjsHttpPollMode = "off";

  /** Peers on the HTTP path at the last `evaluate`. */
  private httpPeerCount = 0;

  /** Last local or remote edit, or a peer joining the HTTP path. */
  private activeAt = Number.NEGATIVE_INFINITY;

  private pollModeTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly ports: DocsCollabHttpSyncPorts) {}

  start(): void {
    if (this.resyncTimer) return;
    this.resyncTimer = setInterval(() => this.resyncDue(), YJS_HTTP_RESYNC_MS);
    this.evaluate();
  }

  stop(): void {
    if (this.flushTimer) clearTimeout(this.flushTimer);
    if (this.evaluateTimer) clearTimeout(this.evaluateTimer);
    if (this.resyncTimer) clearInterval(this.resyncTimer);
    if (this.pollModeTimer) clearTimeout(this.pollModeTimer);
    this.flushTimer = null;
    this.evaluateTimer = null;
    this.resyncTimer = null;
    this.pollModeTimer = null;
    this.pending = [];
    this.unsent = [];
    this.unsentBytes = 0;
    this.httpPeerCount = 0;
    this.updatePollMode();
  }

  evaluate(): void {
    const now = this.ports.now();
    const peers = this.snapshot(now);
    const immediate = this.ports.webrtcUnavailable();
    const httpPeers = httpFallbackPeers(peers, now, immediate);
    const httpIds = new Set(httpPeers.map((peer) => peer.id));
    let sentUnsent = false;
    for (const peer of httpPeers) {
      if (this.httpSince.has(peer.id)) continue;
      this.httpSince.add(peer.id);
      this.activeAt = now;
      this.sendStateVector(peer.id);
      if (this.unsent.length > 0) {
        this.sendUnsent(peer.id);
        sentUnsent = true;
      }
      this.lastResync.set(peer.id, now);
    }
    if (sentUnsent) {
      this.unsent = [];
      this.unsentBytes = 0;
    }
    for (const id of [...this.httpSince]) {
      if (!httpIds.has(id)) this.httpSince.delete(id);
    }
    this.httpPeerCount = httpPeers.length;
    this.updatePollMode();
    this.expireClosedRelayMarks(peers, now);
    for (const peer of relayDuePeers(peers, now, immediate, this.relayRequested)) {
      const reason: Extract<RelayReason, "timeout" | "refresh"> = this.relayIssued.has(peer.id)
        ? "refresh"
        : "timeout";
      this.relayRequested.add(peer.id);
      void this.ports.requestRelay(peer.id, reason).then((outcome) => {
        if (outcome.outcome === "issued") {
          this.relayIssued.add(peer.id);
          const ttlMs = outcome.turn.ttl * 1000;
          if (Number.isFinite(ttlMs) && ttlMs > 0) {
            this.relayRefreshAt.set(peer.id, now + Math.max(0, ttlMs - 60_000));
          }
        }
        this.ports.onRelay(peer.id, peer.name, outcome);
      });
    }
    this.scheduleNextEvaluate(peers, now, immediate);
  }

  /**
   * Fast poll only while edits flow. Two idle editors on the HTTP path, or a
   * peer that left without a leave, poll at the idle cadence (#2156).
   */
  private updatePollMode(): void {
    const now = this.ports.now();
    const quietAt = this.activeAt + YJS_HTTP_ACTIVE_WINDOW_MS;
    let mode: YjsHttpPollMode = "off";
    if (this.httpPeerCount > 0) mode = now < quietAt ? "fast" : "idle";
    if (this.pollModeTimer) clearTimeout(this.pollModeTimer);
    this.pollModeTimer = null;
    if (mode === "fast") {
      this.pollModeTimer = setTimeout(() => {
        this.pollModeTimer = null;
        this.updatePollMode();
      }, quietAt - now);
    }
    if (mode === this.pollMode) return;
    this.pollMode = mode;
    this.ports.setPollMode(mode);
  }

  private noteActivity(): void {
    this.activeAt = this.ports.now();
    if (this.pollMode === "idle") this.updatePollMode();
  }

  /** Re-run `evaluate` when the next peer becomes due for the mailbox or a relay. */
  private scheduleNextEvaluate(
    peers: readonly HttpFallbackPeer[],
    now: number,
    immediate: boolean,
  ): void {
    if (this.evaluateTimer) clearTimeout(this.evaluateTimer);
    this.evaluateTimer = null;
    if (immediate) return;
    let nextAt = Number.POSITIVE_INFINITY;
    for (const peer of peers) {
      if (peer.connected || !hasCap(peer.caps, "yjs_http")) continue;
      for (const after of [YJS_HTTP_FALLBACK_AFTER_MS, YJS_HTTP_RELAY_AFTER_MS]) {
        const dueAt = peer.seenAt + after;
        if (dueAt > now && dueAt < nextAt) nextAt = dueAt;
      }
    }
    if (!Number.isFinite(nextAt)) return;
    this.evaluateTimer = setTimeout(() => {
      this.evaluateTimer = null;
      this.evaluate();
    }, nextAt - now);
  }

  /**
   * A channel that is still down after the credential's refresh window may ask again.
   * Re-ask only after the channel has closed is deliberate with TTL 3600 (up to ~5s HTTP fallback once per hour).
   */
  private expireClosedRelayMarks(peers: readonly HttpFallbackPeer[], now: number): void {
    const connected = new Set(peers.filter((peer) => peer.connected).map((peer) => peer.id));
    for (const id of [...this.relayRequested]) {
      if (connected.has(id)) continue;
      const refreshAt = this.relayRefreshAt.get(id);
      if (refreshAt == null || now < refreshAt) continue;
      this.relayRequested.delete(id);
      this.relayRefreshAt.delete(id);
    }
  }

  noteLocalUpdate(update: Uint8Array): void {
    if (this.ports.meshHydrated && !this.ports.meshHydrated()) return;
    this.noteActivity();
    this.pending.push(update);
    if (this.flushTimer) return;
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      this.flush();
    }, YJS_HTTP_BATCH_MS);
  }

  ingest(messages: readonly DocsHttpMailboxMessage[]): void {
    for (const message of messages) {
      const type = canonicalSignal(message.type);
      if (type !== "yjs" && type !== "yjs_sv") continue;
      const decoded = decodeYjsHttpPayload(message.payload);
      if (!decoded || !message.from) continue;
      if (type === "yjs_sv") {
        this.answerStateVector(message.from, decoded.bytes);
        continue;
      }
      this.noteActivity();
      if (this.ports.deliverRemoteUpdate) {
        this.ports.deliverRemoteUpdate(message.from, decoded.bytes);
        continue;
      }
      const doc = this.ports.getYDoc();
      if (!doc) continue;
      const trust = this.ports.trust(message.from);
      applyGuardedRemoteUpdate({
        doc,
        update: decoded.bytes,
        access: trust.access,
        senderUser: trust.user,
        origin: MESH_ORIGIN,
        from: message.from,
      });
    }
  }

  private flush(): void {
    const updates = this.pending.splice(0);
    if (updates.length === 0) return;
    const now = this.ports.now();
    const peers = this.snapshot(now);
    const httpPeers = httpFallbackPeers(peers, now, this.ports.webrtcUnavailable());
    if (httpPeers.length === 0) {
      this.keepUnsent(updates);
      return;
    }
    const merged = updates.length === 1 ? updates[0]! : Y.mergeUpdates(updates);
    const star = httpFallbackUsesStar(peers, httpPeers);
    for (const piece of splitYjsUpdate(merged)) {
      const payload = encodeYjsHttpPayload(piece, this.nextSeq());
      if (star) {
        this.ports.send("*", "yjs", payload);
        continue;
      }
      for (const peer of httpPeers) this.ports.send(peer.id, "yjs", payload);
    }
  }

  /** Remember updates for a peer that is not on the HTTP path yet; past the cap the resync repairs. */
  private keepUnsent(updates: readonly Uint8Array[]): void {
    for (const update of updates) this.unsentBytes += update.byteLength;
    if (this.unsentBytes > UNSENT_MAX_BYTES) {
      this.unsent = [];
      this.unsentBytes = 0;
      return;
    }
    this.unsent.push(...updates);
  }

  private sendUnsent(peerId: string): void {
    if (this.unsent.length === 0) return;
    const merged = this.unsent.length === 1 ? this.unsent[0]! : Y.mergeUpdates(this.unsent);
    for (const piece of splitYjsUpdate(merged)) {
      this.ports.send(peerId, "yjs", encodeYjsHttpPayload(piece, this.nextSeq()));
    }
  }

  private resyncDue(): void {
    const now = this.ports.now();
    const peers = this.snapshot(now);
    const immediate = this.ports.webrtcUnavailable();
    const httpIds = new Set(httpFallbackPeers(peers, now, immediate).map((peer) => peer.id));
    for (const peer of peers) {
      const onHttp = httpIds.has(peer.id);
      if (!onHttp && !peer.connected) continue;
      const last = this.lastResync.get(peer.id) ?? 0;
      if (now - last < YJS_HTTP_RESYNC_MS) continue;
      if (onHttp) this.sendStateVector(peer.id);
      else this.ports.sendStateVectorOnChannel(peer.id);
      this.lastResync.set(peer.id, now);
    }
  }

  private answerStateVector(peerId: string, stateVector: Uint8Array): void {
    if (this.ports.myAccess() !== "write") return;
    if (this.ports.meshHydrated && !this.ports.meshHydrated()) return;
    const doc = this.ports.getYDoc();
    if (!doc) return;
    const diff = diffForStateVector(doc, stateVector);
    if (diff.byteLength <= 2) return;
    for (const piece of splitYjsUpdate(diff)) {
      this.ports.send(peerId, "yjs", encodeYjsHttpPayload(piece, this.nextSeq()));
    }
  }

  private sendStateVector(peerId: string): void {
    const doc = this.ports.getYDoc();
    if (!doc) return;
    this.ports.send(
      peerId,
      "yjs_sv",
      encodeYjsHttpPayload(Y.encodeStateVector(doc), this.nextSeq()),
    );
  }

  private snapshot(now: number): HttpFallbackPeer[] {
    return this.ports.peers().map((peer) => {
      const seenAt = this.seenAt.get(peer.id) ?? now;
      this.seenAt.set(peer.id, seenAt);
      return { ...peer, seenAt };
    });
  }

  private nextSeq(): number {
    this.seq += 1;
    return this.seq;
  }
}
