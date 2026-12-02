import { rtcLog } from "@/lib/rtc/log";
import {
  MEET_PEER_SIGNAL_KIND,
  peerSignalStats,
  type MeetPeerSignalEnvelope,
} from "@/lib/rtc/session/meet-peer-signal-envelope";
import {
  acceptMeshAnswer,
  acceptMeshIce,
  acceptMeshOffer,
} from "@/lib/rtc/session/mesh-sdp-exchange";
import type {
  HttpSignalingClient,
  HttpSignalingPollMessage,
} from "@/lib/rtc/signaling/http-client";
import type { RtcPeerMesh } from "@/lib/rtc/session/peer-mesh";
import type { PrincipalLinkRegistry } from "@/lib/rtc/session/principal-link-registry";
import { decodeMeetKnockerName } from "@/meet-core/src/meet-control-messages";

/**
 * SPIKE (meet-peer-signal), variant A.
 *
 * PHP keeps the join, the roster and the room cap. Between two people who
 * already hold a Team presence data channel, the call's offer, answer and ICE
 * go over that channel. The receiver only applies a signal when the server's
 * Meet roster lists `from` under the same user the presence link belongs to.
 * No answer in time, or no live link: back to PHP for that pair.
 */

/** No answer on the peer link within this: resend the offer (and ICE) over PHP. */
export const PEER_SIGNAL_ANSWER_WAIT_MS = 2_500;

/** A signal whose sender is not on our Meet roster yet waits this long for a poll. */
export const PEER_SIGNAL_ROSTER_WAIT_MS = 6_000;

/** At most one roster poll per this window while signals wait. */
const ROSTER_KICK_MS = 1_000;

type Pending = { username: string; since: number; items: MeetPeerSignalEnvelope[] };

export type MeetPeerSignalDeps = {
  room: string;
  mesh: () => RtcPeerMesh | null;
  registry: Pick<PrincipalLinkRegistry, "sendToUsername" | "hasOpenLink" | "subscribeMeetSignal">;
  /** Lobby gate: false while this tab waits for admission. */
  shouldHandleRtcSignals?: () => boolean;
  now?: () => number;
};

function jsonable(payload: unknown): unknown {
  if (payload && typeof payload === "object" && "toJSON" in payload) {
    return (payload as { toJSON: () => unknown }).toJSON();
  }
  return payload;
}

export class MeetPeerSignal {
  private readonly httpOnly = new Set<string>();

  private readonly sentIce = new Map<string, unknown[]>();

  private readonly answerTimers = new Map<string, ReturnType<typeof setTimeout>>();

  private readonly pending = new Map<string, Pending>();

  private readonly chains = new Map<string, Promise<void>>();

  private lastKick = 0;

  private sweep: ReturnType<typeof setInterval> | null = null;

  /** The unwrapped HTTP client: fallback sends go straight to PHP. */
  private http: HttpSignalingClient | null = null;

  private unsubscribe: (() => void) | null = null;

  constructor(private readonly deps: MeetPeerSignalDeps) {}

  start(): void {
    this.unsubscribe ??= this.deps.registry.subscribeMeetSignal((username, _pid, envelope) =>
      this.onSignal(username, envelope),
    );
    this.sweep ??= setInterval(() => this.dropExpired(), 1_000);
  }

  stop(): void {
    this.unsubscribe?.();
    this.unsubscribe = null;
    if (this.sweep) clearInterval(this.sweep);
    this.sweep = null;
    for (const timer of this.answerTimers.values()) clearTimeout(timer);
    this.answerTimers.clear();
    this.pending.clear();
    this.sentIce.clear();
    this.httpOnly.clear();
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  private log(event: string, details?: unknown): void {
    rtcLog({ channel: "meet", peerId: this.deps.mesh()?.getMyId() ?? null }, event, details);
  }

  private rosterUser(peerId: string): string | undefined {
    return this.deps
      .mesh()
      ?.getRoomPeers()
      .find((peer) => peer.id === peerId)?.user;
  }

  // ---- send side: wraps the mesh's HTTP signaling client ----

  wrap(client: HttpSignalingClient): HttpSignalingClient {
    this.http = client;
    const send = client.send.bind(client);
    const poll = client.poll.bind(client);
    const noteOffers = (response: unknown): void => {
      const messages = (response as { messages?: HttpSignalingPollMessage[] } | null)?.messages;
      if (!Array.isArray(messages)) return;
      for (const row of messages) if (row.type === "offer") this.noteHttpOffer(row.from);
    };
    client.send = async (input) => {
      const type = input.type;
      if (
        (type === "offer" || type === "answer" || type === "ice") &&
        this.trySend(input.to, type, input.payload)
      ) {
        return { ok: true };
      }
      peerSignalStats().sentHttp += type === "offer" || type === "answer" || type === "ice" ? 1 : 0;
      const response = await send(input);
      noteOffers(response);
      return response;
    };
    client.poll = async (input) => {
      const response = await poll(input);
      noteOffers(response);
      return response;
    };
    return client;
  }

  trySend(to: string, type: "offer" | "answer" | "ice", payload: unknown): boolean {
    if (this.httpOnly.has(to)) return false;
    const mesh = this.deps.mesh();
    const me = mesh?.getMyId();
    const user = this.rosterUser(to);
    if (!mesh || !me || !user) return false;
    const envelope: MeetPeerSignalEnvelope = {
      v: 1,
      kind: MEET_PEER_SIGNAL_KIND,
      room: this.deps.room,
      from: me,
      to,
      type,
      payload: jsonable(payload),
    };
    // Every tab of that user gets it; only the tab whose Meet peer is `to` applies it.
    if (this.deps.registry.sendToUsername(user, envelope) === 0) return false;
    peerSignalStats().sentDc += 1;
    if (type === "ice") {
      const list = this.sentIce.get(to) ?? [];
      list.push(envelope.payload);
      this.sentIce.set(to, list);
    }
    if (type === "offer") this.armAnswerWait(to);
    return true;
  }

  noteHttpOffer(from: string): void {
    if (!this.httpOnly.has(from)) this.log("peer-signal-http-offer", { from });
    this.httpOnly.add(from);
    this.clearAnswerWait(from);
  }

  carries(remoteId: string): boolean {
    if (this.httpOnly.has(remoteId)) return false;
    const user = this.rosterUser(remoteId);
    return user !== undefined && this.deps.registry.hasOpenLink(user);
  }

  private armAnswerWait(to: string): void {
    this.clearAnswerWait(to);
    this.answerTimers.set(
      to,
      setTimeout(() => {
        this.answerTimers.delete(to);
        void this.fallBack(to);
      }, PEER_SIGNAL_ANSWER_WAIT_MS),
    );
  }

  private clearAnswerWait(peerId: string): void {
    const timer = this.answerTimers.get(peerId);
    if (timer !== undefined) clearTimeout(timer);
    this.answerTimers.delete(peerId);
  }

  /** No answer over the peer link: this pair continues on PHP. */
  private async fallBack(to: string): Promise<void> {
    const mesh = this.deps.mesh();
    const pc = mesh?.getPeerConnection(to);
    if (!mesh || !pc || pc.signalingState !== "have-local-offer" || !pc.localDescription) return;
    this.httpOnly.add(to);
    peerSignalStats().fallbacks += 1;
    this.log("peer-signal-fallback", { to });
    try {
      const send = (type: string, payload: unknown) =>
        this.http?.send({
          room: this.deps.room,
          from: mesh.getMyId() ?? "",
          to,
          type,
          payload,
          sessionKey: mesh.getSessionKey() ?? undefined,
        });
      await send("offer", pc.localDescription);
      for (const ice of this.sentIce.get(to) ?? []) await send("ice", ice);
      mesh.kickPoll();
    } catch (error) {
      this.log("peer-signal-fallback-failed", { to, error });
    }
    this.sentIce.delete(to);
  }

  // ---- receive side ----

  private onSignal(username: string, envelope: MeetPeerSignalEnvelope): void {
    const mesh = this.deps.mesh();
    if (!mesh || envelope.room !== this.deps.room) return;
    if (envelope.to !== mesh.getMyId()) return; // another tab of this user, or a stale id
    peerSignalStats().receivedDc += 1;
    if (envelope.type === "answer") this.clearAnswerWait(envelope.from);
    const entry = this.pending.get(envelope.from);
    if (entry && entry.username !== username) {
      this.reject(envelope.from, "user-changed");
      return;
    }
    const next = entry ?? { username, since: this.now(), items: [] };
    next.items.push(envelope);
    this.pending.set(envelope.from, next);
    this.drain(envelope.from);
  }

  /** The Meet roster changed (poll). Signals that waited for a newcomer may now apply. */
  onRoster(): void {
    for (const from of [...this.pending.keys()]) this.drain(from);
  }

  private drain(from: string): void {
    const entry = this.pending.get(from);
    const mesh = this.deps.mesh();
    if (!entry || !mesh) return;
    const peer = mesh.getRoomPeers().find((row) => row.id === from);
    if (!peer) {
      // The sender joined after our last poll. Ask the server, never the sender.
      if (this.now() - this.lastKick >= ROSTER_KICK_MS) {
        this.lastKick = this.now();
        mesh.kickPoll();
      }
      return;
    }
    if (peer.user !== entry.username) {
      this.reject(from, "user-mismatch");
      return;
    }
    if (
      decodeMeetKnockerName(peer.name) != null ||
      this.deps.shouldHandleRtcSignals?.() === false
    ) {
      this.reject(from, "not-admitted");
      return;
    }
    const items = entry.items.splice(0);
    this.pending.delete(from);
    const previous = this.chains.get(from) ?? Promise.resolve();
    const run = previous.then(async () => {
      for (const item of items) {
        try {
          await this.apply(mesh, from, peer.name, item);
        } catch (error) {
          this.log("peer-signal-apply-failed", { from, type: item.type, error });
        }
      }
    });
    this.chains.set(from, run);
    void run.finally(() => {
      if (this.chains.get(from) === run) this.chains.delete(from);
    });
  }

  /** Same handlers as an HTTP poll row; the roster check above replaced the offer gate. */
  private async apply(
    mesh: RtcPeerMesh,
    from: string,
    name: string,
    item: MeetPeerSignalEnvelope,
  ): Promise<void> {
    if (!mesh.getMyId()) return;
    const exchange = mesh.sdpExchange();
    if (item.type === "offer") await acceptMeshOffer(exchange, from, name, item.payload);
    else if (item.type === "answer") await acceptMeshAnswer(exchange, from, item.payload);
    else await acceptMeshIce(exchange, from, item.payload);
  }

  private reject(from: string, reason: string): void {
    const entry = this.pending.get(from);
    this.pending.delete(from);
    peerSignalStats().rejected += entry?.items.length ?? 1;
    this.log("peer-signal-rejected", { from, reason });
  }

  private dropExpired(): void {
    const now = this.now();
    for (const [from, entry] of this.pending) {
      if (now - entry.since > PEER_SIGNAL_ROSTER_WAIT_MS) this.reject(from, "roster-timeout");
    }
  }
}
