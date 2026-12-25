import type { PresenceMeshSession } from "./presence-types";

/**
 * The link state of this browser's presence mesh towards other users (#1943, #2984). Own other
 * browsers never count: they send no `check-now`.
 * - `linked`: an open data channel to at least one other user's peer.
 * - `complete`: every other user's peer in the room is linked (#2523 section 8). A colleague who
 *   is online but not linked (still dialling, WebRTC blocked) would miss the wake path, so the
 *   bell keeps its regular interval while they are here. A room at its peer cap, or one that
 *   refused this browser, is not complete either: the colleague who could not join is not on the
 *   roster. No session, or nobody else: complete.
 */
export function presenceMeshLinks(
  session: PresenceMeshSession | null,
  selfUsername: string,
): { linked: boolean; complete: boolean } {
  if (!session) return { linked: false, complete: true };
  const self = selfUsername.trim().toLowerCase();
  let linked = false;
  let complete = !session.roomFull?.();
  for (const peer of session.getRoomPeers()) {
    const username = (peer.user ?? "").trim().toLowerCase();
    if (username === "" || username === self) continue;
    if (session.isLinked(peer.id)) linked = true;
    else complete = false;
  }
  return { linked, complete };
}
