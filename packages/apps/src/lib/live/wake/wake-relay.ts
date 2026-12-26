import { isProjectWakeRoom } from "./wake-rooms";

/** A wake this tab's mesh received: the room it came in on and the sender's username. */
export type InboundWake = {
  /** Room token, or null from a tab on an older build that did not say. */
  room: string | null;
  sender: string;
  /**
   * False when this window only got a copy of an envelope another window dialed in (presence
   * hands every inbound envelope to every window). Absent means it heard the wake on its own mesh.
   */
  heardOnOwnMesh?: boolean;
};

export type WakeRelayOptions = {
  /** The Team room of a Project room, when this tab holds that Team room; else null. */
  teamRoomOf: (projectRoom: string) => string | null;
  /** Whether `username` has a peer in `room` (a member is in their Team room, a collaborator never). */
  hasPeerInRoom: (room: string, username: string) => boolean;
  /** Send one wake to every linked peer of `room` except this user's own peers. */
  sendWake: (room: string) => void;
};

/**
 * Collaborator relay (#2980 Decision 5). A collaborator holds the Project room but no Team room,
 * so their wake reaches only members with the Project open. A member whose tab holds both the
 * Project room and its Team room forwards that wake once to the Team room.
 *
 * Only Project-room wakes from a sender with no peer in the Team room are relayed, and a relay
 * always lands in a Team room. A Team-room wake is never relayed, so a relayed wake is never
 * forwarded again and the envelope needs no "relayed" mark. Every such member relays; receivers
 * merge the copies in one wake gap. Run this only in the window that dials the mesh, so one
 * browser relays a wake once.
 */
export class WakeRelay {
  constructor(private readonly options: WakeRelayOptions) {}

  /** Returns the Team room the wake was forwarded to, or null. */
  onInbound(wake: InboundWake): string | null {
    const { room, sender } = wake;
    if (room === null || !sender || !isProjectWakeRoom(room)) return null;
    const teamRoom = this.options.teamRoomOf(room);
    if (teamRoom === null) return null;
    if (this.options.hasPeerInRoom(teamRoom, sender)) return null;
    this.options.sendWake(teamRoom);
    return teamRoom;
  }
}
