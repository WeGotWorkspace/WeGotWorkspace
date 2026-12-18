import { toRtcConfig } from "@/lib/rtc/config";
import { rtcSdpMeta } from "@/lib/rtc/log";
import type { RtcSessionBinding } from "@/lib/rtc/session/bindings";
import { linkTagClock, localOfferPayload, newLinkTag } from "@/lib/rtc/session/link-tag";
import { MeshCertificate } from "@/lib/rtc/session/mesh-certificate";
import { openMeetDataChannel } from "@/lib/rtc/session/meet-data-channel";
import type { MeshPeerEntry, MeshPeerRegistry } from "@/lib/rtc/session/mesh-peer-registry";
import type { RtcPeerMeshOptions } from "@/lib/rtc/session/peer-mesh-options";
import { logSelectedPairTelemetry } from "@/lib/rtc/telemetry/selected-pair";
import type { IceMode, RtcSettings, SignalingChannel, TurnCredentials } from "@/lib/rtc/types";

/** A local offer this fresh is still in flight. A second dial would glare. */
const OFFER_PENDING_MS = 10_000;

/** `relay` only when debug force-relay is on and TURN is actually configured. */
export function initialIceMode(
  settings: Pick<RtcSettings, "forceRelay" | "turnAvailable">,
): IceMode {
  return settings.forceRelay && settings.turnAvailable ? "relay" : "direct";
}

/** Sees every mesh-channel text first; `frame` true takes it away from the app. */
export type MeshFrameTap = {
  frame: (remoteId: string, raw: string) => boolean;
  open: (remoteId: string) => void;
};

/** What the dialer needs from the mesh that owns the peer registry. */
export type MeshPeerDialerContext = {
  channel: SignalingChannel;
  rtcSettings: () => RtcSettings;
  binding?: RtcSessionBinding;
  iceCandidatePoolSize?: number;
  peers: MeshPeerRegistry;
  createPeerConnection: (config: RTCConfiguration) => RTCPeerConnection;
  localPeerId: () => string | null;
  isInitiator: (remoteId: string) => boolean;
  log: (event: string, details?: unknown) => void;
  formatOutbound: (description: RTCSessionDescriptionInit) => RTCSessionDescriptionInit;
  sendSignal: (to: string, type: string, payload: unknown) => Promise<void>;
  onRemoteSignalError: (remoteId: string, error: unknown) => void;
  removePeer: (remoteId: string) => void;
  wirePeerConnection: (remoteId: string, entry: MeshPeerEntry) => void;
  /** Meet channel text and open events. Unused on collab and principal. */
  meetEvents?: Pick<RtcPeerMeshOptions, "onMeetData" | "onMeetDataOpen">;
  /** Test clock. Production uses `Date.now` (and `linkTagClock` for link tags). */
  now?: () => number;
  /** Forwarded-signaling frames (#2546) leave the mesh channel here, before the app sees them. */
  frameTap?: MeshFrameTap;
  /** Test seam for the mesh certificate. Production uses `RTCPeerConnection.generateCertificate`. */
  generateCertificate?: () => Promise<RTCCertificate>;
};

/**
 * Brings peer connections up: the ICE transport mode, the `RTCPeerConnection`
 * itself, the media or data binding, whether an existing entry can be reused,
 * the outbound offer, and the one-shot relay retry after a failed direct link.
 */
export class MeshPeerDialer {
  private turn: TurnCredentials | null = null;

  private loggedMissingRelayCredentials = false;

  /** One certificate for every connection of this mesh (#2546). */
  private readonly certificate: MeshCertificate;

  constructor(private readonly context: MeshPeerDialerContext) {
    this.certificate = new MeshCertificate({
      generate: context.generateCertificate,
      createPeerConnection: context.createPeerConnection,
    });
    this.certificate.prepare();
  }

  /** The certificate's fingerprint for the join; undefined where the browser cannot make one. */
  certFingerprint(): Promise<string | undefined> {
    return this.certificate.fingerprint();
  }

  /** The fingerprint the join sent, once known. */
  currentCertFingerprint(): string | undefined {
    return this.certificate.current();
  }

  /** Credentials from a relay request, applied to peer connections created after this. */
  setTurn(turn: TurnCredentials | null): void {
    this.turn = turn;
  }

  /** Force-relay is on, TURN is configured, and no credential has been minted yet. */
  needsRelayCredentials(): boolean {
    const settings = this.context.rtcSettings();
    return settings.forceRelay && settings.turnAvailable && !this.turn;
  }

  /**
   * `relay` only after a precheck has minted credentials. `turnAvailable`
   * alone would mark the entry relay while `toRtcConfig` still leaves the
   * policy at `all`, and that pair never gathers a relay candidate.
   */
  initialMode(): IceMode {
    const settings = this.context.rtcSettings();
    if (!settings.forceRelay || !settings.turnAvailable) return "direct";
    return this.turn ? "relay" : "direct";
  }

  /** Create, register, wire, and bind a peer connection for `remoteId`. */
  createEntry(
    remoteId: string,
    remoteName: string,
    initiator: boolean,
    forcedMode?: IceMode,
  ): MeshPeerEntry {
    const mode = forcedMode ?? this.initialMode();
    const pc = this.makePc(remoteId, mode);
    const entry: MeshPeerEntry = {
      name: remoteName,
      pc,
      mode,
      relayFallbackTried: mode === "relay",
      initiator,
      pendingIce: [],
      signalSent: false,
      dataChannel: this.openMeetChannel(pc, remoteId),
      localTag: newLinkTag(this.context.now?.() ?? linkTagClock()),
      offerSeq: 0,
    };
    this.context.peers.add(remoteId, entry);
    this.context.wirePeerConnection(remoteId, entry);
    this.attachBinding(remoteId, pc, initiator);
    return entry;
  }

  async connectTo(remoteId: string, remoteName: string, forcedMode?: IceMode): Promise<void> {
    const myId = this.context.localPeerId();
    if (!myId || remoteId === myId) return;
    // Debug force-relay must not open a direct PC that wins ICE before the
    // precheck has credentials. The join path awaits that mint first.
    if (this.needsRelayCredentials() && !forcedMode) {
      this.noteMissingRelayCredentials(remoteId);
      return;
    }
    // ICE restart passes `forcedMode` after it has already dropped the old PC.
    if (!forcedMode && this.offerIsPending(remoteId)) {
      this.context.log("peer-skipped", { remoteId, reason: "offer-pending" });
      return;
    }
    const initiator = this.context.isInitiator(remoteId);
    if (this.shouldReusePeerEntry(remoteId, initiator)) return;
    if (this.context.peers.has(remoteId)) this.context.removePeer(remoteId);

    const entry = this.createEntry(remoteId, remoteName, initiator, forcedMode);
    this.context.log("peer-connect-start", {
      remoteId,
      remoteName,
      initiator,
      mode: entry.mode,
    });
    if (!initiator) return;

    const { pc } = entry;
    const offer = await pc.createOffer();
    await pc.setLocalDescription(this.context.formatOutbound(offer));
    entry.offeredAtMs = this.now();
    entry.offerSending = true;
    try {
      await this.context.sendSignal(remoteId, "offer", localOfferPayload(entry));
    } catch (error) {
      entry.offerFailed = true;
      this.context.onRemoteSignalError(remoteId, error);
      throw error;
    } finally {
      entry.offerSending = false;
    }
    entry.signalSent = true;
    this.context.log("offer-sent", { remoteId, ...rtcSdpMeta(pc.localDescription) });
  }

  /**
   * Re-dial a failed direct link over TURN with an ICE restart. Once per peer,
   * and only from the initiator side — the answerer waits for the new offer.
   */
  async restartWithRelay(remoteId: string, entry: MeshPeerEntry): Promise<boolean> {
    if (
      !entry.initiator ||
      entry.mode === "relay" ||
      entry.relayFallbackTried ||
      !this.context.rtcSettings().turnAvailable
    ) {
      return false;
    }
    entry.relayFallbackTried = true;
    this.context.log("relay-fallback-start", { remoteId, initiator: entry.initiator });
    try {
      this.context.removePeer(remoteId);
      await this.connectTo(remoteId, entry.name, "relay");
      const next = this.context.peers.get(remoteId);
      if (!next?.initiator) return false;
      const offer = await next.pc.createOffer({ iceRestart: true });
      await next.pc.setLocalDescription(this.context.formatOutbound(offer));
      next.offeredAtMs = this.now();
      await this.context.sendSignal(remoteId, "offer", localOfferPayload(next));
      next.signalSent = true;
      this.context.log("relay-fallback-offer-sent", { remoteId });
      void logSelectedPairTelemetry(
        this.context.channel,
        this.context.localPeerId(),
        remoteId,
        next.pc,
        "relay-fallback",
      );
      return true;
    } catch (error) {
      this.context.log("relay-fallback-failed", { remoteId, error });
      return false;
    }
  }

  /** One log per dialer when force-relay has no credential yet, so no direct PC opens. */
  private noteMissingRelayCredentials(remoteId: string): void {
    if (this.loggedMissingRelayCredentials) return;
    if (!this.needsRelayCredentials()) return;
    this.loggedMissingRelayCredentials = true;
    this.context.log("relay-mode-without-credentials", { remoteId });
  }

  /** The last offer is still in `have-local-offer` and is less than 10s old. */
  private offerIsPending(remoteId: string): boolean {
    const entry = this.context.peers.get(remoteId);
    if (!entry || entry.pc.signalingState !== "have-local-offer") return false;
    if (entry.offeredAtMs == null) return false;
    return this.now() - entry.offeredAtMs < OFFER_PENDING_MS;
  }

  private now(): number {
    return this.context.now?.() ?? Date.now();
  }

  /** Keep a live link instead of renegotiating; drop failed ones so the dial proceeds. */
  private shouldReusePeerEntry(remoteId: string, initiator: boolean): boolean {
    const entry = this.context.peers.get(remoteId);
    if (!entry) return false;
    if (entry.pc.connectionState === "failed" || entry.pc.iceConnectionState === "failed") {
      this.context.removePeer(remoteId);
      return false;
    }
    const bindingKind = this.context.binding?.kind;
    if (bindingKind === "data" && entry.dataChannel?.readyState === "open") return true;
    if (bindingKind === "media" && entry.pc.connectionState === "connected") return true;
    if (!initiator) return true;
    return entry.signalSent;
  }

  private makePc(remoteId: string, mode: IceMode): RTCPeerConnection {
    const config = toRtcConfig(this.context.rtcSettings(), mode, {
      iceCandidatePoolSize: this.context.iceCandidatePoolSize,
      turn: this.turn,
    });
    const certificates = this.certificate.certificates();
    if (certificates) config.certificates = certificates;
    this.context.log("pc-created", {
      remoteId,
      mode,
      iceTransportPolicy: config.iceTransportPolicy,
    });
    return this.context.createPeerConnection(config);
  }

  /** Negotiated Meet chat channel, created with the peer connection. Collab keeps its own binding. */
  private openMeetChannel(pc: RTCPeerConnection, remoteId: string): RTCDataChannel | null {
    if (this.context.channel !== "meet") return null;
    const events = this.context.meetEvents;
    const tap = this.context.frameTap;
    return openMeetDataChannel(
      pc,
      (data) => {
        if (tap?.frame(remoteId, data)) return;
        events?.onMeetData?.(remoteId, data, pc);
      },
      () => {
        tap?.open(remoteId);
        events?.onMeetDataOpen?.(remoteId);
      },
    );
  }

  private attachBinding(remoteId: string, pc: RTCPeerConnection, initiator: boolean): void {
    const binding = this.context.binding;
    const entry = this.context.peers.get(remoteId);
    if (!binding || !entry) return;
    if (binding.kind === "media") {
      entry.remoteStream = binding.attach(pc, remoteId, initiator);
      return;
    }
    if (this.context.channel === "meet") return;
    if (initiator) {
      entry.dataChannel = binding.attachInitiator(pc, remoteId, this.context.frameTap);
      return;
    }
    binding.attachReceiver(
      pc,
      remoteId,
      (channel) => {
        entry.dataChannel = channel;
      },
      this.context.frameTap,
    );
  }
}
