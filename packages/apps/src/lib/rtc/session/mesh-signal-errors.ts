import { hasSignalErrorCode } from "@/lib/rtc/signaling/error-code";

/** Signaling rejected the local peer id — the mesh rejoins under a new one. */
export function isUnknownPeerError(error: unknown): boolean {
  return hasSignalErrorCode(error, "unknown_peer");
}

/** The remote id is not a live peer — a ghost from a stale roster. */
export function isInvalidPeerError(error: unknown): boolean {
  return hasSignalErrorCode(error, "invalid_peer");
}
