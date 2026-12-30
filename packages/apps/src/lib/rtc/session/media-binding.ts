/**
 * The media binding: Meet's links carry camera, microphone and screen. It lives
 * apart from `bindings.ts`, which Presence loads in every app, so this code loads
 * with the Meet route only.
 */
import {
  adoptRelaySlotFromTrack,
  MEDIA_KINDS,
  openIdleMediaSendSlots,
  reserveMediaSendSlots,
  type MediaKind,
} from "@/lib/rtc/session/media-send-slots";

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

export type MediaBindingOptions = {
  getLocalStream: () => MediaStream | null;
  onRemoteStream?: (remoteId: string, stream: MediaStream) => void;
  /** A track on the relay slot (#2562). It never joins the person's remote stream. */
  onRelaySlotTrack?: (remoteId: string, track: MediaStreamTrack) => void;
};

export function createMediaBinding(options: MediaBindingOptions) {
  return {
    kind: "media" as const,
    /** `sent`: the track each kind's senders carry on the other links (a screen share). */
    attach(
      pc: RTCPeerConnection,
      remoteId: string,
      initiator = false,
      sent?: ReadonlyMap<MediaKind, MediaStreamTrack>,
    ): MediaStream {
      const localStream = options.getLocalStream();
      const tracks = linkSendTracks(localStream, sent);
      for (const track of tracks) {
        if (localStream) pc.addTrack(track, localStream);
        else pc.addTrack(track);
      }
      // The answerer opens its slots in `prepareAnswer`: an offer only reuses
      // transceivers that `addTrack` created.
      if (initiator) reserveMediaSendSlots(pc, localStream, tracks);
      const remoteStream = new MediaStream();
      pc.ontrack = (event) => {
        const track = event.track;
        if (adoptRelaySlotFromTrack(pc, event)) {
          options.onRelaySlotTrack?.(remoteId, track);
          return;
        }
        if (track && !remoteStream.getTracks().includes(track)) {
          remoteStream.addTrack(track);
        }
        event.streams[0]?.getTracks().forEach((t) => {
          if (!remoteStream.getTracks().includes(t)) {
            remoteStream.addTrack(t);
          }
        });
        options.onRemoteStream?.(remoteId, remoteStream);
      };
      return remoteStream;
    },
    /** Runs after the remote offer is applied, before the answer is created. */
    prepareAnswer(pc: RTCPeerConnection): void {
      openIdleMediaSendSlots(pc);
    },
  };
}
