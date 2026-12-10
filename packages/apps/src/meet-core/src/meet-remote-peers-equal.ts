import type { MeetRemotePeer } from "@/meet-core/src/meet-call-types";

type MediaFlags = { camera: boolean; mic: boolean; screen?: boolean } | null;

function sameFlags(a: MediaFlags, b: MediaFlags): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.camera === b.camera && a.mic === b.mic && a.screen === b.screen;
}

/**
 * Whether two peer lists show the same thing. The roster is rebuilt from the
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
