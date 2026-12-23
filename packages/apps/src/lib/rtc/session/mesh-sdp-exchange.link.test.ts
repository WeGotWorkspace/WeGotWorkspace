import { describe, expect, it } from "vitest";
import { localOfferPayload, newLinkTag, tagLocalCandidate } from "@/lib/rtc/session/link-tag";
import type { MeshPeerEntry } from "@/lib/rtc/session/mesh-peer-registry";
import {
  acceptMeshAnswer,
  acceptMeshIce,
  acceptMeshOffer,
  type MeshSdpExchange,
} from "@/lib/rtc/session/mesh-sdp-exchange";

/**
 * #2937 as a state machine: two sides, a mailbox each, and a fake connection
 * that models what matters here: ICE credentials. A connection that applies a
 * remote description with new remote credentials restarts ICE and makes new
 * local ones, as a browser does. Two connections can pair only when each one's
 * remote credentials are the other's current local ones.
 */

let pcCount = 0;

class FakePc {
  readonly id = ++pcCount;
  signalingState: RTCSignalingState = "stable";
  connectionState: RTCPeerConnectionState = "new";
  localDescription: RTCSessionDescriptionInit | null = null;
  remoteDescription: RTCSessionDescriptionInit | null = null;
  generation = 1;
  version = 0;
  readonly added: string[] = [];

  ufrag(): string {
    return `pc${this.id}g${this.generation}`;
  }

  private sdp(): string {
    this.version += 1;
    return `v=0\r\no=- ${this.id} ${this.version} IN IP4 0.0.0.0\r\na=ice-ufrag:${this.ufrag()}\r\n`;
  }

  async createOffer(options?: RTCOfferOptions): Promise<RTCSessionDescriptionInit> {
    if (options?.iceRestart) this.generation += 1;
    return { type: "offer", sdp: this.sdp() };
  }

  async createAnswer(): Promise<RTCSessionDescriptionInit> {
    return { type: "answer", sdp: this.sdp() };
  }

  async setLocalDescription(description: RTCSessionDescriptionInit): Promise<void> {
    if (description.type === "rollback") {
      this.signalingState = "stable";
      return;
    }
    this.localDescription = description;
    this.signalingState = description.type === "offer" ? "have-local-offer" : "stable";
  }

  async setRemoteDescription(description: RTCSessionDescriptionInit): Promise<void> {
    const before = remoteUfrag(this.remoteDescription);
    // New remote credentials on a connection that had some: an ICE restart.
    if (description.type === "offer" && before && before !== remoteUfrag(description)) {
      this.generation += 1;
    }
    this.remoteDescription = description;
    this.signalingState = description.type === "offer" ? "have-remote-offer" : "stable";
  }

  async addIceCandidate(candidate: RTCIceCandidateInit): Promise<void> {
    this.added.push(String(candidate.candidate));
  }

  close(): void {
    this.signalingState = "closed";
  }
}

function remoteUfrag(description: RTCSessionDescriptionInit | null): string | undefined {
  return /a=ice-ufrag:(\S+)/.exec(description?.sdp ?? "")?.[1];
}

/** Both ends hold each other's current credentials and are done negotiating. */
function paired(a: FakePc, b: FakePc): boolean {
  return (
    a.signalingState === "stable" &&
    b.signalingState === "stable" &&
    remoteUfrag(a.remoteDescription) === b.ufrag() &&
    remoteUfrag(b.remoteDescription) === a.ufrag()
  );
}

type Message = { type: "offer" | "answer" | "ice"; payload: unknown };

let clock = 1_000;

class Side {
  /** Meet rebuilds a replaced link; collab and presence have no rebuild port. */
  canRebuild = true;
  readonly entries = new Map<string, MeshPeerEntry>();
  readonly inbox: Message[] = [];
  readonly logs: string[] = [];
  other!: Side;

  constructor(
    readonly id: string,
    /** False: an older client that sends no tags. */
    private readonly tags: boolean,
  ) {}

  entry(): MeshPeerEntry {
    const entry = this.entries.get(this.other.id);
    if (!entry) throw new Error(`${this.id} has no entry`);
    return entry;
  }

  pc(): FakePc {
    return this.entry().pc as unknown as FakePc;
  }

  create(initiator: boolean): MeshPeerEntry {
    this.drop();
    clock += 1_000;
    const entry = {
      name: this.other.id,
      pc: new FakePc() as unknown as RTCPeerConnection,
      mode: "direct",
      relayFallbackTried: false,
      initiator,
      pendingIce: [],
      signalSent: false,
      ...(this.tags ? { localTag: newLinkTag(clock), offerSeq: 0 } : {}),
    } as MeshPeerEntry;
    this.entries.set(this.other.id, entry);
    return entry;
  }

  drop(): void {
    this.entries.get(this.other.id)?.pc.close();
    this.entries.delete(this.other.id);
  }

  /** Initiator: a new connection and its offer, as the dialer makes them. */
  async dial(): Promise<void> {
    const entry = this.create(true);
    const offer = await entry.pc.createOffer();
    await entry.pc.setLocalDescription(offer);
    this.send("offer", localOfferPayload(entry));
  }

  async restartIce(): Promise<void> {
    const entry = this.entry();
    const offer = await entry.pc.createOffer({ iceRestart: true });
    await entry.pc.setLocalDescription(offer);
    this.send("offer", localOfferPayload(entry));
  }

  /** One trickled host candidate of the current connection. */
  trickle(): void {
    const candidate = { candidate: `candidate:${this.pc().ufrag()} 1 udp 1 10.0.0.1 9 typ host` };
    this.send("ice", { candidates: [tagLocalCandidate(this.entry(), candidate)] });
  }

  send(type: Message["type"], payload: unknown): void {
    this.other.inbox.push({ type, payload });
  }

  exchange(): MeshSdpExchange {
    return {
      getPeer: (remoteId) => this.entries.get(remoteId),
      createEntry: (_remoteId, _name, initiator) => this.create(initiator),
      needsRelayCredentials: () => false,
      prepareRelay: async () => undefined,
      formatInbound: (payload) => {
        const raw = payload as RTCSessionDescriptionInit;
        return { type: raw.type, sdp: raw.sdp };
      },
      formatOutbound: (description) => description,
      sendSignal: async (_to, type, payload) => this.send(type as Message["type"], payload),
      onSignalError: () => undefined,
      onSignaled: () => undefined,
      dropPeer: () => this.drop(),
      ...(this.canRebuild ? { rebuildPeer: () => void this.dial() } : {}),
      log: (event) => this.logs.push(event),
    };
  }

  /** Read the whole mailbox in order, as one poll would. */
  async read(): Promise<void> {
    for (const message of this.inbox.splice(0)) {
      if (message.type === "offer") {
        await acceptMeshOffer(this.exchange(), this.other.id, this.other.id, message.payload);
      } else if (message.type === "answer") {
        await acceptMeshAnswer(this.exchange(), this.other.id, message.payload);
      } else {
        await acceptMeshIce(this.exchange(), this.other.id, message.payload);
      }
    }
  }
}

function pair(tags: boolean): { offerer: Side; answerer: Side } {
  const offerer = new Side("R", tags);
  const answerer = new Side("V", tags);
  offerer.other = answerer;
  answerer.other = offerer;
  return { offerer, answerer };
}

/** Connected pair, then the answerer stalls and both sides rebuild (#2937, episode 1). */
async function stallAndRebuild(tags: boolean) {
  const { offerer, answerer } = pair(tags);
  await offerer.dial();
  await answerer.read();
  await offerer.read();
  expect(paired(offerer.pc(), answerer.pc())).toBe(true);

  // The answerer's network stalls. The offerer restarts ICE; that offer and its
  // candidates wait in the answerer's mailbox.
  await offerer.restartIce();
  offerer.trickle();
  const oldCandidate = answerer.inbox.pop() as Message;
  // The server drops the stalled peer: the offerer closes its connection. When
  // the peer is back, both sides start over, and the old signals are still queued.
  offerer.drop();
  answerer.create(false);
  await offerer.dial();
  offerer.trickle();
  // The old connection's candidate comes last (it took the other signaling path).
  answerer.inbox.push(oldCandidate);
  // One poll hands the answerer everything; one poll hands the offerer both answers.
  await answerer.read();
  await offerer.read();
  await answerer.read();
  await offerer.read();
  return { offerer, answerer };
}

describe("signals of a replaced connection (#2937)", () => {
  it("a rebuilt pair pairs up although the old connection's signals were still queued", async () => {
    const { offerer, answerer } = await stallAndRebuild(true);
    expect(paired(offerer.pc(), answerer.pc())).toBe(true);
    expect(offerer.logs).toContain("answer-ignored");
    expect(answerer.logs).toContain("peer-link-replaced");
    expect(answerer.logs).toContain("ice-ignored");
    // Only the live connection's candidate reached the answerer's connection.
    expect(answerer.pc().added).toEqual([
      `candidate:${offerer.pc().ufrag()} 1 udp 1 10.0.0.1 9 typ host`,
    ]);
  });

  it("without tags (an older client) the same sequence leaves the pair stuck", async () => {
    const { offerer, answerer } = await stallAndRebuild(false);
    expect(paired(offerer.pc(), answerer.pc())).toBe(false);
  });

  it("keeps a newer connection's candidates that come before its offer", async () => {
    const { offerer, answerer } = pair(true);
    await offerer.dial();
    await answerer.read();
    await offerer.read();
    await offerer.dial();
    offerer.trickle();
    // The candidate overtakes the offer of its connection.
    const [offer, candidate] = answerer.inbox.splice(0);
    answerer.inbox.push(candidate as Message, offer as Message);
    await answerer.read();
    await offerer.read();
    expect(answerer.logs).not.toContain("ice-ignored");
    expect(answerer.pc().added).toEqual([
      `candidate:${offerer.pc().ufrag()} 1 udp 1 10.0.0.1 9 typ host`,
    ]);
    expect(paired(offerer.pc(), answerer.pc())).toBe(true);
  });

  it("ignores an offer from a connection older than the one it answered", async () => {
    const { offerer, answerer } = pair(true);
    await offerer.dial();
    const stale = answerer.inbox.splice(0);
    await offerer.dial();
    await answerer.read();
    await offerer.read();
    const live = answerer.pc();
    // The first connection's offer arrives late (another signaling path).
    answerer.inbox.push(...stale);
    await answerer.read();
    expect(answerer.logs).toContain("offer-ignored");
    expect(answerer.pc()).toBe(live);
    expect(paired(offerer.pc(), answerer.pc())).toBe(true);
  });

  it("ignores an answer to an earlier offer of the same connection", async () => {
    const { offerer, answerer } = pair(true);
    await offerer.dial();
    await answerer.read();
    const firstAnswer = offerer.inbox.splice(0);
    await offerer.restartIce();
    offerer.inbox.push(...firstAnswer);
    await offerer.read();
    expect(offerer.logs).toContain("answer-ignored");
    expect(offerer.pc().signalingState).toBe("have-local-offer");
    await answerer.read();
    await offerer.read();
    expect(paired(offerer.pc(), answerer.pc())).toBe(true);
  });

  it("rebuilds on the offering side when a new connection on the other side answers", async () => {
    const { offerer, answerer } = pair(true);
    await offerer.dial();
    await answerer.read();
    await offerer.read();
    // The answerer replaced its connection (a reload kept its peer id); the
    // offerer's ICE restart is answered by the new one.
    answerer.create(false);
    await offerer.restartIce();
    await answerer.read();
    const restarted = offerer.pc();
    await offerer.read();
    expect(offerer.logs).toContain("peer-link-replaced");
    expect(offerer.pc()).not.toBe(restarted);
    await answerer.read();
    await offerer.read();
    expect(paired(offerer.pc(), answerer.pc())).toBe(true);
  });

  it("applies that answer as before on a channel without a rebuild (collab, presence)", async () => {
    const { offerer, answerer } = pair(true);
    offerer.canRebuild = false;
    await offerer.dial();
    await answerer.read();
    await offerer.read();
    answerer.create(false);
    await offerer.restartIce();
    await answerer.read();
    const restarted = offerer.pc();
    await offerer.read();
    expect(offerer.logs).not.toContain("peer-link-replaced");
    expect(offerer.pc()).toBe(restarted);
    expect(paired(offerer.pc(), answerer.pc())).toBe(true);
  });
});
