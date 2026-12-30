import type { RtcSessionBinding } from "@/lib/rtc/session/bindings";
import { DataChannelOutbound } from "@/lib/rtc/session/data-channel-outbound";
import {
  fillEmptyMediaSendSlots,
  mediaSenderFor,
  type MediaKind,
} from "@/lib/rtc/session/media-send-slots";
import type { IceMode, RtcLinkState } from "@/lib/rtc/types";

export type MeshPeerEntry = {
  name: string;
  pc: RTCPeerConnection;
  mode: IceMode;
  relayFallbackTried: boolean;
  initiator: boolean;
  pendingIce: RTCIceCandidateInit[];
  signalSent: boolean;
  /** `Date.now` when the local offer was set. The dialer skips a second offer for 10s. */
  offeredAtMs?: number;
  /** Which connection a signal belongs to (#2937), see `link-tag.ts`. */
  localTag?: string;
  offerSeq?: number;
  remoteTag?: string;
  remoteSeq?: number;
  /** The dial's offer is on its way to the server, or could not be sent (#2937). */
  offerSending?: boolean;
  offerFailed?: boolean;
  remoteStream?: MediaStream;
  dataChannel?: RTCDataChannel | null;
  /** Roster capabilities. `yjs_http` selects the HTTP fallback. */
  caps?: readonly string[];
};

/**
 * The live peer entries of one mesh: an `RTCPeerConnection` per remote id with
 * its data channel or remote stream, the link state derived from the active
 * binding, and teardown. Deciding who to dial stays with the mesh.
 */
export class MeshPeerRegistry {
  private readonly entries = new Map<string, MeshPeerEntry>();

  private readonly outbound = new Map<string, DataChannelOutbound>();

  /** Last track handed to `replaceSenderTrack` per kind, for slots opened later. */
  private readonly sentTracks = new Map<MediaKind, MediaStreamTrack>();

  /** Roster caps recorded before the peer entry exists. Applied in `add`. */
  private readonly announcedCaps = new Map<string, readonly string[]>();

  constructor(
    private readonly binding: RtcSessionBinding | undefined,
    private readonly onSendFailed?: (remoteId: string, error: unknown) => void,
  ) {}

  get size(): number {
    return this.entries.size;
  }

  get(remoteId: string): MeshPeerEntry | undefined {
    return this.entries.get(remoteId);
  }

  has(remoteId: string): boolean {
    return this.entries.has(remoteId);
  }

  add(remoteId: string, entry: MeshPeerEntry): void {
    const announced = this.announcedCaps.get(remoteId);
    if (announced !== undefined && entry.caps === undefined) entry.caps = announced;
    this.entries.set(remoteId, entry);
  }

  /** Snapshot of the ids, safe to iterate while closing peers. */
  ids(): string[] {
    return [...this.entries.keys()];
  }

  values(): MeshPeerEntry[] {
    return [...this.entries.values()];
  }

  /** Close and forget a peer. Returns its display name, or null when unknown. */
  close(remoteId: string): string | null {
    const entry = this.entries.get(remoteId);
    if (!entry) return null;
    entry.dataChannel?.close();
    entry.pc.close();
    this.entries.delete(remoteId);
    this.outbound.delete(remoteId);
    return entry.name;
  }

  peerConnection(remoteId: string): RTCPeerConnection | null {
    return this.entries.get(remoteId)?.pc ?? null;
  }

  dataChannel(remoteId: string): RTCDataChannel | null {
    return this.entries.get(remoteId)?.dataChannel ?? null;
  }

  remoteStream(remoteId: string): MediaStream | null {
    return this.entries.get(remoteId)?.remoteStream ?? null;
  }

  linkState(entry: MeshPeerEntry): RtcLinkState {
    if (this.binding?.kind === "data") {
      return this.binding.linkState(entry.dataChannel ?? null, entry.pc);
    }
    const state = entry.pc.connectionState;
    if (state === "connected") return "connected";
    if (state === "connecting" || state === "new") return "connecting";
    if (state === "failed") return "failed";
    if (state === "disconnected") return "disconnected";
    return "closed";
  }

  linkStateOf(remoteId: string): RtcLinkState | null {
    const entry = this.entries.get(remoteId);
    return entry ? this.linkState(entry) : null;
  }

  /** Open data channels for a data binding, connected peer connections otherwise. */
  linkCount(): number {
    if (this.binding?.kind === "data") {
      let count = 0;
      for (const entry of this.entries.values()) {
        if (entry.dataChannel?.readyState === "open") count += 1;
      }
      return count;
    }
    let count = 0;
    for (const entry of this.entries.values()) {
      if (entry.pc.connectionState === "connected") count += 1;
    }
    return count;
  }

  rememberCaps(remoteId: string, caps: readonly string[] | undefined): void {
    if (caps && caps.length > 0) this.announcedCaps.set(remoteId, caps);
    else this.announcedCaps.delete(remoteId);
    const entry = this.entries.get(remoteId);
    if (entry) entry.caps = caps;
  }

  broadcastJson(message: unknown, payload?: Uint8Array): void {
    for (const remoteId of this.entries.keys()) this.sendJsonTo(remoteId, message, payload);
  }

  sendJsonTo(remoteId: string, message: unknown, payload?: Uint8Array): void {
    const entry = this.entries.get(remoteId);
    const channel = entry?.dataChannel;
    if (!channel || channel.readyState !== "open") return;
    this.sender(remoteId, channel).send(message, payload);
  }

  private sender(remoteId: string, channel: RTCDataChannel): DataChannelOutbound {
    const existing = this.outbound.get(remoteId);
    if (existing?.owns(channel)) return existing;
    const created = new DataChannelOutbound(channel, (error) => this.failSend(remoteId, error));
    this.outbound.set(remoteId, created);
    return created;
  }

  private failSend(remoteId: string, error: unknown): void {
    const message = error instanceof Error ? error.message : String(error);
    console.warn("[rtc] datachannel-send-failed", { remoteId, message });
    this.onSendFailed?.(remoteId, error);
  }

  /** The track `replaceSenderTrack` last put on every peer, per kind; a new link starts from it. */
  sentTracksByKind(): ReadonlyMap<MediaKind, MediaStreamTrack> {
    return this.sentTracks;
  }

  /**
   * Put `track` on every peer: on the sender that carries `kind`, or on the empty
   * send slot an audio-only join left for it.
   */
  async replaceSenderTrack(kind: MediaKind, track: MediaStreamTrack): Promise<void> {
    this.sentTracks.set(kind, track);
    const updates: Promise<void>[] = [];
    for (const entry of this.entries.values()) {
      const sender = mediaSenderFor(entry.pc, kind);
      if (!sender) continue;
      updates.push(sender.replaceTrack(track));
    }
    await Promise.all(updates);
  }

  /**
   * Answerer, between the remote offer and the answer: open the offered send
   * slots and place a track that was turned on before they existed.
   */
  async prepareAnswer(pc: RTCPeerConnection): Promise<void> {
    if (this.binding?.kind !== "media") return;
    this.binding.prepareAnswer(pc);
    await fillEmptyMediaSendSlots(pc, this.sentTracks);
  }
}
