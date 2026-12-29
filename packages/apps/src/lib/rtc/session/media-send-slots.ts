/**
 * Every media link carries one audio and one video send slot, even when the
 * local stream lacks that kind (an audio-only join). Turning the camera or mic
 * on later fills the empty slot with `replaceTrack`, which needs no new offer.
 * Without a slot the track has nowhere to go, because the mesh only renegotiates
 * from the initiator side.
 */
const MEDIA_KINDS = ["audio", "video"] as const;

export type MediaKind = (typeof MEDIA_KINDS)[number];

/**
 * Relay slot (#2562): one extra video transceiver per call link that a relay
 * fills with a forwarded camera. Added only after both sides sent
 * `relay-cap`, known by connection (a replaced connection has none) and by
 * `mid`, never by position. The offer names its stream `wgw-relay`, so the
 * answering side can keep the track out of the person's own stream.
 */
export const RELAY_SLOT_STREAM_ID = "wgw-relay";

const relaySlots = new WeakMap<RTCPeerConnection, RTCRtpTransceiver>();

export function relaySlotOf(pc: RTCPeerConnection): RTCRtpTransceiver | null {
  return relaySlots.get(pc) ?? null;
}

/** Offering side: add the slot once. No offer here; the caller re-offers. */
export function addRelaySlot(pc: RTCPeerConnection): RTCRtpTransceiver {
  const known = relaySlots.get(pc);
  if (known) return known;
  const streams = typeof MediaStream === "function" ? [new MediaStream()] : [];
  const slot = pc.addTransceiver("video", { direction: "sendrecv", streams });
  relaySlots.set(pc, slot);
  return slot;
}

/**
 * Answering side: the transceiver with this `mid` is the slot. The first slot
 * stays: a later `mid` for the same connection is refused (null).
 */
export function adoptRelaySlot(
  pc: RTCPeerConnection,
  mid: string,
  transceiver?: RTCRtpTransceiver,
): RTCRtpTransceiver | null {
  const known = relaySlots.get(pc);
  if (known) return known.mid === mid ? known : null;
  const slot = transceiver ?? transceiversOf(pc).find((candidate) => candidate.mid === mid);
  if (!slot || slot.mid !== mid) return null;
  relaySlots.set(pc, slot);
  return slot;
}

/** Answering side, in `ontrack`: a track on the `wgw-relay` stream is the slot's. */
export function adoptRelaySlotFromTrack(
  pc: RTCPeerConnection,
  event: Pick<RTCTrackEvent, "streams" | "transceiver">,
): boolean {
  const known = relaySlots.get(pc);
  if (known) return known === event.transceiver;
  if (!event.streams.some((stream) => stream.id === RELAY_SLOT_STREAM_ID)) return false;
  relaySlots.set(pc, event.transceiver);
  return true;
}

/**
 * The offer as it is signaled: the slot's `msid` names `wgw-relay`. The
 * local description keeps the browser's own stream id.
 */
export function withRelaySlotStream(
  description: RTCSessionDescriptionInit,
  mid: string,
): RTCSessionDescriptionInit {
  const sdp = description.sdp ?? "";
  const sections = sdp.split(/(?=\r\nm=)/);
  const renamed = sections.map((section) => {
    if (!new RegExp(`\\r\\na=mid:${escapeRegExp(mid)}(\\r\\n|$)`).test(section)) return section;
    return section
      .replace(/(\r\na=msid:)\S+/g, `$1${RELAY_SLOT_STREAM_ID}`)
      .replace(/(\r\na=ssrc:\d+ msid:)\S+/g, `$1${RELAY_SLOT_STREAM_ID}`);
  });
  return { type: description.type, sdp: renamed.join("") };
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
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

/**
 * The tracks a new link starts with: for each kind, the live track every other
 * link sends (`replaceTrack` put it there, as a screen share does), else the
 * local stream's own. Without this a link opened during a screen share starts
 * from the camera, which the stream still holds (#3210).
 */
export function linkSendTracks(
  stream: MediaStream | null,
  sent: ReadonlyMap<MediaKind, MediaStreamTrack> = new Map(),
): MediaStreamTrack[] {
  const tracks: MediaStreamTrack[] = [];
  for (const kind of MEDIA_KINDS) {
    const replaced = sent.get(kind);
    if (replaced && replaced.readyState !== "ended") tracks.push(replaced);
    else tracks.push(...(stream?.getTracks().filter((track) => track.kind === kind) ?? []));
  }
  return tracks;
}

/** Initiator: add an empty send-receive slot for each kind the link does not send. */
export function reserveMediaSendSlots(
  pc: RTCPeerConnection,
  stream: MediaStream | null,
  sending: readonly MediaStreamTrack[] = stream?.getTracks() ?? [],
): void {
  if (typeof pc.addTransceiver !== "function") return;
  for (const kind of MEDIA_KINDS) {
    if (sending.some((track) => track.kind === kind)) continue;
    pc.addTransceiver(kind, { direction: "sendrecv", streams: stream ? [stream] : [] });
  }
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

/**
 * The sender that carries `kind`: the one with a track, else an empty send
 * slot. Never the relay slot.
 */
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
