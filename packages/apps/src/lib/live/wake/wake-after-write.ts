import { sendMeshRoomWake } from "@/lib/jmap-client/push/mesh-check-now";
import { pickWakeRooms, type WakeTarget } from "./wake-rooms";

/**
 * After a successful write: wake the rooms whose rosters are the write's audience (#2982).
 * Each linked peer in those rooms, except this user's own, gets one content-free wake; the mesh
 * throttles to one wake per room per gap. A room this tab does not hold is skipped. Without a
 * mesh this does nothing and the bell still delivers.
 *
 * Replaces `checkNowAfterWrite` and `sendMeshCheckNow` once the apps declare their room (#2983).
 */
export function wakeAfterWrite(targets: readonly WakeTarget[]): void {
  const rooms = pickWakeRooms(targets);
  if (rooms.length > 0) sendMeshRoomWake(rooms);
}
