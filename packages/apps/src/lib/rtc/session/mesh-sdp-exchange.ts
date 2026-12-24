import { rtcSdpMeta } from "@/lib/rtc/log";
import { icePayloadCandidates } from "@/lib/rtc/session/ice-batch";
import type { MeshPeerEntry } from "@/lib/rtc/session/mesh-peer-registry";
import {
  candidateMatches,
  isOlderLinkTag,
  localAnswerPayload,
  readLinkTags,
  untagCandidate,
} from "@/lib/rtc/session/link-tag";
import { flushPendingIce, safeSetRemoteDescription } from "@/lib/rtc/session/sdp";

/**
 * Offer, answer, and ICE application for one mesh. Kept off `RtcPeerMesh` so
 * that file stays under the 800-line ceiling.
 */
export type MeshSdpExchange = {
  getPeer: (remoteId: string) => MeshPeerEntry | undefined;
  createEntry: (remoteId: string, remoteName: string, initiator: boolean) => MeshPeerEntry;
  needsRelayCredentials: () => boolean;
  prepareRelay: () => Promise<void>;
  formatInbound: (payload: unknown, fallbackType: RTCSdpType) => RTCSessionDescriptionInit | null;
  formatOutbound: (description: RTCSessionDescriptionInit) => RTCSessionDescriptionInit;
  sendSignal: (to: string, type: string, payload: unknown) => Promise<void>;
  onSignalError: (remoteId: string, error: unknown) => void;
  onSignaled: (remoteId: string) => void;
  /** Media hook between the applied remote offer and the answer (send slots). */
  prepareAnswer?: (pc: RTCPeerConnection) => Promise<void>;
  /** Close listeners and drop the map slot. Used when the pc is already `closed`. */
  dropPeer: (remoteId: string) => void;
  /**
   * The answer came from a connection the other side made after ours (#2937): it
   * rebuilt its end, so the offering side starts a fresh connection too.
   */
  rebuildPeer?: (remoteId: string) => void;
  log: (event: string, details?: unknown) => void;
};

function replaceIfClosed(exchange: MeshSdpExchange, remoteId: string): void {
  const entry = exchange.getPeer(remoteId);
  if (entry?.pc.signalingState !== "closed") return;
  exchange.dropPeer(remoteId);
}

async function applyRemoteDescription(
  exchange: MeshSdpExchange,
  remoteId: string,
  pc: RTCPeerConnection,
  desc: RTCSessionDescriptionInit,
): Promise<void> {
  try {
    await safeSetRemoteDescription(pc, desc);
  } catch (error) {
    exchange.onSignaled(remoteId);
    exchange.log("remote-description-failed", {
      remoteId,
      message: error instanceof Error ? error.message : String(error),
    });
    throw error;
  }
}

async function rollBackIfUnstable(pc: RTCPeerConnection): Promise<void> {
  if (pc.signalingState === "stable") return;
  try {
    await pc.setLocalDescription({ type: "rollback" });
  } catch {
    // Ignore rollback failures on incompatible states.
  }
}

export async function acceptMeshOffer(
  exchange: MeshSdpExchange,
  from: string,
  peerName: string,
  payload: unknown,
): Promise<void> {
  exchange.log("offer-received", { from, ...rtcSdpMeta(payload) });
  const sdp = exchange.formatInbound(payload, "offer");
  if (!sdp) return;
  replaceIfClosed(exchange, from);
  if (!exchange.getPeer(from) && exchange.needsRelayCredentials()) {
    await exchange.prepareRelay();
    if (exchange.needsRelayCredentials()) {
      exchange.log("offer-dropped", { from, reason: "relay-credentials-missing" });
      return;
    }
  }
  const tags = readLinkTags(payload);
  const carried = dropReplacedLink(exchange, from, tags.lid);
  if (!carried) return;
  const entry = exchange.getPeer(from) ?? exchange.createEntry(from, peerName, false);
  entry.pendingIce.push(...carried);
  if (isRepeatedOffer(entry.pc, sdp)) {
    // The same offer again (a presence link, then PHP after a late answer):
    // send the answer we already have, do not renegotiate.
    exchange.log("offer-repeated", { from });
    await sendAnswer(exchange, from, entry);
    return;
  }
  await rollBackIfUnstable(entry.pc);
  await applyRemoteDescription(exchange, from, entry.pc, sdp);
  entry.remoteTag = tags.lid;
  entry.remoteSeq = tags.seq;
  await flushPendingIce(entry.pc, entry.pendingIce, entry.remoteTag);
  await exchange.prepareAnswer?.(entry.pc);
  const answer = await entry.pc.createAnswer();
  const formatted = exchange.formatOutbound(answer);
  await entry.pc.setLocalDescription(formatted);
  await sendAnswer(exchange, from, entry);
}

/**
 * An offer from another connection than the one this entry answered (#2937).
 * A newer one means the other side rebuilt its end: drop ours, so the offer
 * lands on a fresh connection instead of renegotiating a dead one. An older
 * one is a leftover of a connection the other side has already replaced.
 * Returns null when the offer is to be ignored, else the candidates of the
 * offering connection that came before its offer, for the fresh entry.
 */
function dropReplacedLink(
  exchange: MeshSdpExchange,
  from: string,
  offered: string | undefined,
): RTCIceCandidateInit[] | null {
  const entry = exchange.getPeer(from);
  const known = entry?.remoteTag;
  if (!entry || offered === undefined || known === undefined || offered === known) return [];
  if (isOlderLinkTag(offered, known)) {
    exchange.log("offer-ignored", { from, reason: "older-link" });
    return null;
  }
  exchange.log("peer-link-replaced", { remoteId: from, side: "answerer" });
  const early = entry.pendingIce.filter((candidate) => readLinkTags(candidate).lid === offered);
  exchange.dropPeer(from);
  return early;
}

function isRepeatedOffer(pc: RTCPeerConnection, offer: RTCSessionDescriptionInit): boolean {
  return (
    pc.signalingState === "stable" &&
    pc.localDescription?.type === "answer" &&
    offer.sdp !== undefined &&
    sameOffer(pc.remoteDescription?.sdp, offer.sdp)
  );
}

/**
 * The same offer keeps its `o=` line (session id + version); a new offer or ICE
 * restart bumps the version. Gathered candidates alter the rest of the SDP.
 */
function sameOffer(known: string | undefined, offered: string): boolean {
  if (known === undefined) return false;
  if (known === offered) return true;
  const origin = (sdp: string) => /^o=.*$/m.exec(sdp)?.[0];
  const a = origin(known);
  return a !== undefined && a === origin(offered);
}

async function sendAnswer(
  exchange: MeshSdpExchange,
  from: string,
  entry: MeshPeerEntry,
): Promise<void> {
  try {
    await exchange.sendSignal(from, "answer", localAnswerPayload(entry));
  } catch (error) {
    exchange.onSignalError(from, error);
    return;
  }
  entry.signalSent = true;
  exchange.onSignaled(from);
  exchange.log("answer-sent", { to: from, ...rtcSdpMeta(entry.pc.localDescription) });
}

export async function acceptMeshAnswer(
  exchange: MeshSdpExchange,
  from: string,
  payload: unknown,
): Promise<void> {
  exchange.log("answer-received", { from, ...rtcSdpMeta(payload) });
  const entry = exchange.getPeer(from);
  if (!entry) return;
  const sdp = exchange.formatInbound(payload, "answer");
  if (!sdp) return;
  if (entry.pc.signalingState === "closed") {
    exchange.dropPeer(from);
    exchange.log("answer-ignored", { remoteId: from, signalingState: "closed" });
    return;
  }
  if (entry.pc.signalingState !== "have-local-offer") {
    exchange.log("answer-ignored", {
      remoteId: from,
      signalingState: entry.pc.signalingState,
    });
    return;
  }
  const tags = readLinkTags(payload);
  if (!answersCurrentOffer(entry, tags)) {
    exchange.log("answer-ignored", { remoteId: from, reason: "other-offer", ...tags });
    return;
  }
  if (
    exchange.rebuildPeer &&
    tags.lid !== undefined &&
    entry.remoteTag !== undefined &&
    tags.lid !== entry.remoteTag
  ) {
    // Our offer renegotiates a connection the other side has replaced: its new
    // one answered. Start over on a fresh connection on both ends. Channels
    // without a rebuild (collab, presence) apply the answer as before.
    exchange.log("peer-link-replaced", { remoteId: from, side: "offerer" });
    exchange.rebuildPeer(from);
    return;
  }
  await applyRemoteDescription(exchange, from, entry.pc, sdp);
  if (tags.lid !== undefined) entry.remoteTag = tags.lid;
  await flushPendingIce(entry.pc, entry.pendingIce, entry.remoteTag);
}

/**
 * An answer that names an offer must name this connection's latest one. An
 * answer from an older client names none and is taken as before.
 */
function answersCurrentOffer(entry: MeshPeerEntry, tags: ReturnType<typeof readLinkTags>): boolean {
  if (tags.re === undefined || entry.localTag === undefined) return true;
  if (tags.re !== entry.localTag) return false;
  return tags.rn === undefined || tags.rn === entry.offerSeq;
}

export async function acceptMeshIce(
  exchange: MeshSdpExchange,
  from: string,
  payload: unknown,
): Promise<void> {
  const entry = exchange.getPeer(from);
  if (!entry) return;
  let stale = 0;
  for (const candidate of icePayloadCandidates(payload)) {
    // Candidates of a connection this entry no longer talks to (#2937). A newer
    // one's wait with the pending ones: its offer may still be on its way.
    if (!candidateMatches(candidate, entry.remoteTag)) {
      const lid = readLinkTags(candidate).lid;
      if (lid !== undefined && entry.remoteTag && isOlderLinkTag(entry.remoteTag, lid)) {
        entry.pendingIce.push(candidate);
      } else {
        stale += 1;
      }
      continue;
    }
    if (!entry.pc.remoteDescription) {
      entry.pendingIce.push(candidate);
      continue;
    }
    try {
      await entry.pc.addIceCandidate(untagCandidate(candidate));
    } catch {
      if (!entry.pc.remoteDescription) entry.pendingIce.push(candidate);
    }
  }
  if (stale > 0) exchange.log("ice-ignored", { from, reason: "other-link", count: stale });
}
