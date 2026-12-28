import { addRelaySlot, relaySlotOf, withRelaySlotStream } from "@/lib/rtc/session/media-send-slots";
import type { NetClass } from "@/lib/rtc/net-probe";
import { resetNetClass } from "@/lib/rtc/net-probe";
import { canonicalNetClass } from "@/lib/rtc/net-probe";
import { netClassForJoin } from "@/lib/rtc/net-probe-session";
import { IceOutbound, peerAcceptsIceBatch } from "@/lib/rtc/session/ice-batch";
import {
  GIVE_UP_AFTER_FAILED_DIALS,
  IceRecovery,
  RECOVERY_TIMEOUT_MS,
} from "@/lib/rtc/session/ice-recovery";
import { localOfferPayload } from "@/lib/rtc/session/link-tag";
import { OfferGate } from "@/lib/rtc/session/offer-gate";
import type { MeshPeerEntry } from "@/lib/rtc/session/mesh-peer-registry";
import { MeshRelay } from "@/lib/rtc/session/mesh-relay";
import type { RtcPeerMeshOptions } from "@/lib/rtc/session/peer-mesh-options";
import type { RosterPeerClock } from "@/lib/rtc/session/roster-peer-clock";
import type { RtcPeerDescriptor, RtcSettings } from "@/lib/rtc/types";
import type { RelayRequestClient, RelayRequestOutcome } from "@/lib/rtc/session/relay-request";

/**
 * ICE batching, relay requests, and network-change restart for one mesh.
 * Kept off `RtcPeerMesh` so that file stays under the 800-line ceiling.
 */
export type MeshConnectivityHost = {
  room: string;
  channel: string;
  settings: () => RtcSettings;
  iceCandidatePoolSize?: number;
  schedule: typeof setTimeout;
  cancel: typeof clearTimeout;
  localPeerId: () => string | null;
  localNet: () => NetClass | undefined;
  setLocalNet: (net: NetClass | undefined) => void;
  roomPeers: () => readonly RtcPeerDescriptor[];
  peerEntry: (remoteId: string) => MeshPeerEntry | undefined;
  peerIds: () => string[];
  peerConnection: (remoteId: string) => RTCPeerConnection | null;
  isInitiator: (remoteId: string) => boolean;
  sendIce: (remoteId: string, payload: unknown) => void;
  sendOffer: (remoteId: string, description: RTCSessionDescriptionInit | null) => Promise<void>;
  formatOutbound: (description: RTCSessionDescriptionInit) => RTCSessionDescriptionInit;
  setTurn: (turn: ReturnType<MeshRelay["credentials"]>) => void;
  relayCredentials: () => ReturnType<MeshRelay["credentials"]>;
  onRelayOutcome?: (remoteId: string, name: string, outcome: RelayRequestOutcome) => void;
  onRelayGiveUp: (remoteId: string, entry: MeshPeerEntry) => void;
  /** Failed dials of a pair, and its reconnect (`IceRecovery`, #2985): for the poll cadence. */
  noteDialFailed?: (remoteId: string, count: number) => void;
  noteDialOk?: (remoteId: string) => void;
  kickPoll: () => void;
  log: (event: string, details?: unknown) => void;
  relayWaitMs?: (remoteId: string) => number | undefined;
  postRelay?: RelayRequestClient["postRelay"];
  /** New connection and offer for a stuck pair (#2937). Leave out to never rebuild. */
  rebuildPeer?: (remoteId: string) => void;
};

export type MeshConnectivity = {
  iceOut: IceOutbound;
  relay: MeshRelay;
  recovery: IceRecovery;
  /** No recovery offer while signaling is down (#2985). */
  gate: OfferGate;
};

export type MeshSurface = {
  options: RtcPeerMeshOptions;
  scheduleTimeout: typeof setTimeout;
  cancelTimeout: typeof clearTimeout;
  getMyId: () => string | null;
  getLocalNet: () => NetClass | undefined;
  setLocalNet: (net: NetClass | undefined) => void;
  getRoomPeers: () => readonly RtcPeerDescriptor[];
  peerEntry: (remoteId: string) => MeshPeerEntry | undefined;
  peerIds: () => string[];
  peerConnection: (remoteId: string) => RTCPeerConnection | null;
  isInitiator: (remoteId: string) => boolean;
  sendSignal: (to: string, type: string, payload: unknown) => Promise<void>;
  onSignalError: (remoteId: string, error: unknown) => void;
  formatOutbound: (description: RTCSessionDescriptionInit) => RTCSessionDescriptionInit;
  setTurn: (turn: ReturnType<MeshRelay["credentials"]>) => void;
  restartWithRelay: (remoteId: string, entry: MeshPeerEntry) => Promise<boolean>;
  onGiveUp: (remoteId: string, entry: MeshPeerEntry) => void;
  /** Per-pair relay wait (Meet: link vs PHP signaling). Undefined: the default wait. */
  relayWaitMs?: (remoteId: string) => number | undefined;
  /** Close and forget one pair locally (no `onPeerRemoved`). */
  removePeer: (remoteId: string) => void;
  /** Counts failed dials and reconnects per pair, for the poll cadence (#2985). */
  dialClock?: Pick<RosterPeerClock, "noteFailedDial" | "noteDialOk">;
  /** Dial one pair: a new connection, and an offer on the offering side. */
  connectTo: (remoteId: string, name: string) => Promise<void>;
  kickPoll: () => void;
  log: (event: string, details?: unknown) => void;
  sessionKey: () => string | null;
  rtcSettings: () => RtcSettings;
};

export function hostFromSurface(surface: MeshSurface): MeshConnectivityHost {
  const relayFn = surface.options.signaling.relay;
  return {
    room: surface.options.room,
    channel: surface.options.channel,
    settings: () => surface.rtcSettings(),
    iceCandidatePoolSize: surface.options.iceCandidatePoolSize,
    schedule: surface.scheduleTimeout,
    cancel: surface.cancelTimeout,
    localPeerId: () => surface.getMyId(),
    localNet: () => surface.getLocalNet(),
    setLocalNet: (net) => surface.setLocalNet(net),
    roomPeers: () => surface.getRoomPeers(),
    peerEntry: (remoteId) => surface.peerEntry(remoteId),
    peerIds: () => surface.peerIds(),
    peerConnection: (remoteId) => surface.peerConnection(remoteId),
    isInitiator: (remoteId) => surface.isInitiator(remoteId),
    sendIce: (remoteId, payload) => {
      void surface
        .sendSignal(remoteId, "ice", payload)
        .catch((error) => surface.onSignalError(remoteId, error));
    },
    sendOffer: (remoteId, description) =>
      surface
        .sendSignal(remoteId, "offer", description)
        .catch((error) => surface.onSignalError(remoteId, error)),
    formatOutbound: (description) => surface.formatOutbound(description),
    setTurn: (turn) => surface.setTurn(turn),
    relayCredentials: () => null,
    onRelayOutcome: surface.options.onRelayOutcome,
    onRelayGiveUp: (remoteId, entry) => {
      void surface.restartWithRelay(remoteId, entry).then((retried) => {
        if (!retried) surface.onGiveUp(remoteId, entry);
      });
    },
    kickPoll: () => surface.kickPoll(),
    log: (event, details) => surface.log(event, details),
    relayWaitMs: surface.relayWaitMs,
    rebuildPeer: stuckPeerRebuilder(surface),
    noteDialFailed: (remoteId, count) => {
      // The poll stops dialling this peer fast from here on (#2985); live specs read it.
      if (count === GIVE_UP_AFTER_FAILED_DIALS) surface.log("peer-given-up", { remoteId, count });
      surface.dialClock?.noteFailedDial(remoteId, count);
    },
    noteDialOk: (remoteId) => surface.dialClock?.noteDialOk(remoteId),
    postRelay:
      typeof relayFn === "function"
        ? (roomId, body) =>
            relayFn.call(surface.options.signaling, {
              room: roomId,
              ...body,
              sessionKey: surface.sessionKey() ?? undefined,
            })
        : undefined,
  };
}

/**
 * Meet only: replace a stuck pair's connection (#2937). Drop it and dial again,
 * which makes a new connection (new tag) and sends a fresh offer. Offering side
 * only; a connected pair, or one no longer on the roster, is left alone.
 */
export function stuckPeerRebuilder(surface: MeshSurface): ((remoteId: string) => void) | undefined {
  if (surface.options.channel !== "meet") return undefined;
  return (remoteId) => {
    const entry = surface.peerEntry(remoteId);
    if (!entry || !surface.isInitiator(remoteId)) return;
    if (entry.pc.connectionState === "connected") return;
    if (!surface.getRoomPeers().some((peer) => peer.id === remoteId)) return;
    surface.log("peer-rebuild", {
      remoteId,
      connectionState: entry.pc.connectionState,
      iceConnectionState: entry.pc.iceConnectionState,
    });
    surface.removePeer(remoteId);
    void surface.connectTo(remoteId, entry.name).catch((error: unknown) => {
      surface.log("peer-rebuild-failed", { remoteId, message: String(error) });
    });
  };
}

export function buildMeshConnectivity(host: MeshConnectivityHost): MeshConnectivity {
  const iceOut = new IceOutbound({
    acceptsBatch: (remoteId) =>
      peerAcceptsIceBatch(host.roomPeers().find((peer) => peer.id === remoteId)?.caps),
    send: (remoteId, payload) => host.sendIce(remoteId, payload),
    schedule: host.schedule,
    cancel: host.cancel,
  });
  const relayBox: { current: MeshRelay | null } = { current: null };
  const gate = new OfferGate({
    kickPoll: () => host.kickPoll(),
    schedule: host.schedule,
    cancel: host.cancel,
    log: (event, details) => host.log(event, details),
  });
  const recovery = new IceRecovery({
    isInitiator: (remoteId) => host.isInitiator(remoteId),
    remoteNet: (remoteId) =>
      canonicalNetClass(host.roomPeers().find((peer) => peer.id === remoteId)?.net),
    localNet: () => host.localNet(),
    alreadyRequested: (remoteId) => relayBox.current?.hasRequested(remoteId) ?? false,
    markRequested: () => undefined,
    restartIce: (remoteId) => {
      const relay = relayBox.current;
      void (async () => {
        if (relay) await relay.onIceRestart(remoteId);
        await restartPeerIce(host, remoteId);
      })();
    },
    requestRelay: (remoteId, reason) => {
      const relay = relayBox.current;
      if (!relay) return;
      void relay.request(remoteId, reason).then(() => host.setTurn(relay.credentials()));
    },
    resetRelayFallback: (remoteId) => {
      const entry = host.peerEntry(remoteId);
      if (entry) entry.relayFallbackTried = false;
    },
    relayWaitMs: host.relayWaitMs,
    isConnected: (remoteId) => host.peerEntry(remoteId)?.pc.connectionState === "connected",
    rebuild: host.rebuildPeer,
    link: (remoteId) => {
      const entry = host.peerEntry(remoteId);
      if (!entry) return undefined;
      const failed =
        entry.pc.connectionState === "failed" || entry.pc.iceConnectionState === "failed";
      return {
        offerSending: entry.offerSending === true,
        broken: failed || entry.offerFailed === true,
      };
    },
    failed: (remoteId) => {
      // A relay ask is under way: its apply re-dials (`onRelayGiveUp`), not this.
      if (relayBox.current?.hasRequested(remoteId)) return;
      const entry = host.peerEntry(remoteId);
      const failed =
        entry?.pc.connectionState === "failed" || entry?.pc.iceConnectionState === "failed";
      // Still `failed` after the relay ask: re-dial over TURN once, else give up.
      if (entry && failed) host.onRelayGiveUp(remoteId, entry);
    },
    dialFailed: host.noteDialFailed,
    dialOk: host.noteDialOk,
    gate,
    schedule: host.schedule,
    cancel: host.cancel,
  });
  const relay = new MeshRelay({
    enabled: () =>
      typeof host.postRelay === "function" &&
      (host.channel === "meet" || host.settings().forceRelay),
    roomId: host.room,
    settings: host.settings,
    iceCandidatePoolSize: host.iceCandidatePoolSize,
    localPeerId: () => host.localPeerId(),
    localNet: () => host.localNet(),
    peerName: (remoteId) => host.peerEntry(remoteId)?.name ?? "Peer",
    postRelay: host.postRelay,
    getPeerConnection: (remoteId) => host.peerConnection(remoteId),
    peerIds: () => host.peerIds(),
    onOutcome: (remoteId, name, outcome) => {
      if (outcome.outcome === "issued") host.setTurn(outcome.turn);
      host.onRelayOutcome?.(remoteId, name, outcome);
    },
    onApplied: (remoteId) => {
      recovery.onRelayApplied(remoteId);
      host.schedule(() => {
        const entry = host.peerEntry(remoteId);
        if (!entry) return;
        const up =
          entry.pc.connectionState === "connected" ||
          entry.pc.iceConnectionState === "connected" ||
          entry.pc.iceConnectionState === "completed";
        if (!up) host.onRelayGiveUp(remoteId, entry);
      }, RECOVERY_TIMEOUT_MS);
    },
    log: (event, details) => host.log(event, details),
  });
  relayBox.current = relay;
  return { iceOut, relay, recovery, gate };
}

export async function restartPeerIce(host: MeshConnectivityHost, remoteId: string): Promise<void> {
  const entry = host.peerEntry(remoteId);
  if (!entry || typeof entry.pc.restartIce !== "function") return;
  try {
    entry.pc.restartIce();
  } catch {
    return;
  }
  if (!host.isInitiator(remoteId)) return;
  const offer = await entry.pc.createOffer({ iceRestart: true });
  await entry.pc.setLocalDescription(host.formatOutbound(offer));
  await host.sendOffer(remoteId, localOfferPayload(entry));
}

export function bindNetworkRecovery(host: MeshConnectivityHost, recovery: IceRecovery): () => void {
  if (typeof window === "undefined") return () => {};
  const onChange = () => {
    resetNetClass();
    host.setLocalNet(undefined);
    void netClassForJoin(host.settings()).then((net) => host.setLocalNet(net));
    recovery.restartAll(host.peerIds());
    host.kickPoll();
  };
  window.addEventListener("online", onChange);
  const connection = (navigator as Navigator & { connection?: EventTarget }).connection;
  connection?.addEventListener("change", onChange);
  return () => {
    window.removeEventListener("online", onChange);
    connection?.removeEventListener("change", onChange);
  };
}

/** How long the relay slot's re-offer waits for the answer before the caller retries. */
const RELAY_SLOT_ANSWER_MS = 10_000;

function waitForStable(
  host: MeshConnectivityHost,
  pc: RTCPeerConnection,
  ms: number,
): Promise<boolean> {
  return new Promise((resolve) => {
    const done = (stable: boolean) => {
      pc.removeEventListener("signalingstatechange", onChange);
      host.cancel(timer);
      resolve(stable);
    };
    const onChange = () => {
      if (pc.signalingState === "stable") done(true);
      else if (pc.signalingState === "closed") done(false);
    };
    const timer = host.schedule(() => done(false), ms);
    pc.addEventListener("signalingstatechange", onChange);
  });
}

/**
 * Relay slot (#2562), offering side only: add the slot and make one new offer
 * on the live connection (no ICE restart, no new connection), then wait for
 * the answer. Returns the slot's `mid`, or null when this side does not offer,
 * the connection is mid-negotiation, or the answer did not come; the caller
 * tries again later. A slot that is already negotiated returns its `mid`.
 */
export async function addPeerRelaySlot(
  host: MeshConnectivityHost,
  remoteId: string,
): Promise<string | null> {
  const entry = host.peerEntry(remoteId);
  if (!entry || !host.isInitiator(remoteId)) return null;
  const { pc } = entry;
  const known = relaySlotOf(pc);
  if (known?.mid && pc.signalingState === "stable") return known.mid;
  if (pc.signalingState !== "stable") return null;
  const slot = addRelaySlot(pc);
  try {
    const offer = await pc.createOffer();
    await pc.setLocalDescription(host.formatOutbound(offer));
  } catch (error) {
    host.log("relay-slot-offer-failed", { remoteId, message: String(error) });
    return null;
  }
  const mid = slot.mid;
  if (!mid || !pc.localDescription) return null;
  const answered = waitForStable(host, pc, RELAY_SLOT_ANSWER_MS);
  await host.sendOffer(
    remoteId,
    localOfferPayload(entry, withRelaySlotStream(pc.localDescription, mid)),
  );
  host.log("relay-slot-offered", { remoteId, mid });
  return (await answered) ? mid : null;
}
