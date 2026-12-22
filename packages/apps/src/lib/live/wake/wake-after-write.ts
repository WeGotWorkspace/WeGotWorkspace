import { sendMeshRoomWake } from "@/lib/jmap-client/push/mesh-check-now";
import { pickWakeRooms, type WakeTarget } from "./wake-rooms";

/**
 * After a successful write: wake the rooms whose rosters are the write's audience (#2982).
 * Each linked peer in those rooms, except this user's own, gets one content-free wake; the mesh
 * throttles to one wake per room per gap. A room this tab does not hold is skipped. Without a
 * mesh this does nothing and the bell still delivers.
 *
 * Apps reach it through their write paths (#2983): collections through
 * `wakeAfterCollectionWrite`, Drive, Chat, threads and Projects through `wake-targets.ts`.
 * Named wakes (`sendMeshCheckNow`) stay for user grants and the server's `X-Wgw-Notified`.
 */
export function wakeAfterWrite(targets: readonly WakeTarget[]): void {
  const rooms = pickWakeRooms(targets);
  if (rooms.length > 0) sendMeshRoomWake(rooms);
}
