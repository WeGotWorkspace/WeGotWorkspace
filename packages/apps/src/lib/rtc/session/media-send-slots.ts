/**
 * Every media link carries one audio and one video send slot, even when the
 * local stream lacks that kind (an audio-only join). Turning the camera or mic
 * on later fills the empty slot with `replaceTrack`, which needs no new offer.
 * Without a slot the track has nowhere to go, because the mesh only renegotiates
 * from the initiator side.
 */
const MEDIA_KINDS = ["audio", "video"] as const;

export type MediaKind = (typeof MEDIA_KINDS)[number];

/** Spike (meet-cascade): one extra video slot per call link that a relay fills with a forwarded track. */
export function cascadeEnabled(): boolean {
  try {
    return globalThis.localStorage?.getItem("wgw.spike.meetCascade") === "1";
  } catch {
    return false;
  }
}

/** Spike: the relay slot is the last video transceiver, once a link has two. */
export function relaySlotOf(pc: RTCPeerConnection): RTCRtpTransceiver | null {
  if (!cascadeEnabled()) return null;
  const videos = transceiversOf(pc).filter((t) => transceiverKind(t) === "video");
  return videos.length >= 2 ? (videos[videos.length - 1] ?? null) : null;
}

function transceiversOf(pc: RTCPeerConnection): RTCRtpTransceiver[] {
  return typeof pc.getTransceivers === "function" ? pc.getTransceivers() : [];
}

function transceiverKind(transceiver: RTCRtpTransceiver): string | undefined {
  return transceiver.receiver?.track?.kind;
}

function sends(direction: RTCRtpTransceiverDirection): boolean {
  return direction === "sendrecv" || direction === "sendonly";
}

/** Initiator: add an empty send-receive slot for each kind the local stream lacks. */
export function reserveMediaSendSlots(pc: RTCPeerConnection, stream: MediaStream | null): void {
  if (typeof pc.addTransceiver !== "function") return;
  for (const kind of MEDIA_KINDS) {
    const hasTrack =
      kind === "audio"
        ? (stream?.getAudioTracks().length ?? 0) > 0
        : (stream?.getVideoTracks().length ?? 0) > 0;
    if (hasTrack) continue;
    pc.addTransceiver(kind, { direction: "sendrecv", streams: stream ? [stream] : [] });
  }
  // Spike: the relay slot, no stream so the far side never groups it with this person.
  if (cascadeEnabled()) pc.addTransceiver("video", { direction: "sendrecv" });
}

/**
 * Answerer, after the remote offer and before the answer: a slot the offer made
 * for a kind this side does not send yet comes in as `recvonly`. Answer it as
 * send-receive so a later track can be placed on it.
 */
export function openIdleMediaSendSlots(pc: RTCPeerConnection): void {
  for (const transceiver of transceiversOf(pc)) {
    const kind = transceiverKind(transceiver);
    if (kind !== "audio" && kind !== "video") continue;
    if (transceiver.direction !== "recvonly" || transceiver.sender.track) continue;
    transceiver.direction = "sendrecv";
  }
}

/** The sender that carries `kind`: the one with a track, else an empty send slot. */
export function mediaSenderFor(pc: RTCPeerConnection, kind: MediaKind): RTCRtpSender | null {
  const relay = relaySlotOf(pc);
  const live = pc
    .getSenders()
    .find((sender) => sender.track?.kind === kind && sender !== relay?.sender);
  if (live) return live;
  const slot = transceiversOf(pc).find(
    (transceiver) =>
      transceiver !== relay &&
      transceiverKind(transceiver) === kind &&
      !transceiver.sender.track &&
      sends(transceiver.direction),
  );
  return slot?.sender ?? null;
}

/**
 * Answerer, right after `openIdleMediaSendSlots`: a camera, mic or screen share
 * turned on before the offer arrived had no slot to go to. Put it on the slot now.
 */
export async function fillEmptyMediaSendSlots(
  pc: RTCPeerConnection,
  tracks: ReadonlyMap<MediaKind, MediaStreamTrack>,
): Promise<void> {
  for (const [kind, track] of tracks) {
    if (track.readyState === "ended") continue;
    const sender = mediaSenderFor(pc, kind);
    if (sender && !sender.track) await sender.replaceTrack(track);
  }
}
