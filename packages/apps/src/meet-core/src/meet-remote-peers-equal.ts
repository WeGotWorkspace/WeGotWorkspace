import type { MeetRemotePeer } from "@/meet-core/src/meet-call-types";

type MediaFlags = {
  camera: boolean;
  mic: boolean;
  screen?: boolean;
  screenPaused?: boolean;
} | null;

function sameFlags(a: MediaFlags, b: MediaFlags): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.camera === b.camera &&
    a.mic === b.mic &&
    a.screen === b.screen &&
    // A pause that starts or ends changes only this flag (#2938); absent is not paused.
    Boolean(a.screenPaused) === Boolean(b.screenPaused)
  );
}

/**
 * The stream's tracks as they are now. The media binding adds tracks to the
 * same `MediaStream`, so comparing the stream object misses a late track.
 */
export function meetStreamSignature(stream: MediaStream | null | undefined): string {
  return (stream?.getTracks() ?? [])
    .map((track) => `${track.id}:${track.kind}:${track.readyState}:${track.enabled}:${track.muted}`)
    .join("|");
}

/**
 * Whether two peer lists show the same thing. Keeping the previous list when
 * nothing changed means the call store publishes no new snapshot. The roster is rebuilt from the
 * connections on every poll; publishing an equal list would re-render
 * everything that reads the call store.
 */
export function sameMeetRemotePeers(
  a: readonly MeetRemotePeer[],
  b: readonly MeetRemotePeer[],
): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  return a.every((peer, index) => {
    const other = b[index];
    return (
      other !== undefined &&
      peer.id === other.id &&
      peer.name === other.name &&
      peer.stream === other.stream &&
      peer.streamSignature === other.streamSignature &&
      peer.connectionState === other.connectionState &&
      sameFlags(peer.remoteMedia, other.remoteMedia) &&
      sameFlags(peer.disclosedMedia, other.disclosedMedia)
    );
  });
}

/** A `setPeers` updater that keeps the previous list when `next` shows the same. */
export function keepMeetPeersIfSame(
  next: MeetRemotePeer[],
): (previous: MeetRemotePeer[]) => MeetRemotePeer[] {
  return (previous) => (sameMeetRemotePeers(previous, next) ? previous : next);
}
