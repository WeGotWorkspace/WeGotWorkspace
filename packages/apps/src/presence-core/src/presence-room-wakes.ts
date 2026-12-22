import { CheckNowThrottle } from "@/lib/jmap-client/push/check-now-throttle";
import type { InboundWake } from "@/lib/jmap-client/push/mesh-check-now";
import { isProjectWakeRoom, isTeamWakeRoom } from "@/lib/live/wake/wake-rooms";
import { WakeRelay } from "@/lib/live/wake/wake-relay";
import { presenceCheckNowEnvelope } from "@/presence-core/src/presence-envelope";
import type { PresenceMeshSession } from "@/presence-core/src/presence-types";

export type PresenceRoomWakesOptions = {
  /** The joined session and this user's name, or null while not joined. */
  joinedSession: () => { session: PresenceMeshSession; selfUsername: string } | null;
  /** See `PresenceStoreOptions.wakeRelayTeamRoomOf`. */
  teamRoomOf?: (projectRoom: string) => string | null;
  now: () => number;
  setTimeoutFn: (callback: () => void, ms: number) => unknown;
  clearTimeoutFn: (handle: unknown) => void;
};

/**
 * Room wakes over the presence mesh (#2982): Team and Project rooms. Own writes and relays share
 * one throttle, so a room gets at most one wake per gap from this window. The collaborator relay
 * (#2980 Decision 5) runs only in the window that dials the mesh.
 */
export class PresenceRoomWakes {
  private readonly throttle: CheckNowThrottle;

  private readonly relay: WakeRelay | null;

  constructor(private readonly options: PresenceRoomWakesOptions) {
    this.throttle = new CheckNowThrottle({
      send: (rooms) => {
        for (const room of rooms) this.sendNow(room);
      },
      normalize: (room) => room.trim(),
      now: options.now,
      setTimeoutFn: options.setTimeoutFn,
      clearTimeoutFn: options.clearTimeoutFn,
    });
    const teamRoomOf = options.teamRoomOf;
    this.relay = teamRoomOf
      ? new WakeRelay({
          teamRoomOf,
          hasPeerInRoom: (room, username) =>
            options.joinedSession()?.session.hasPeerInRoom?.(room, username) ?? true,
          sendWake: (room) => this.request(room),
        })
      : null;
  }

  /** Presence carries the Team rooms and the Project rooms. */
  holdsRoom(room: string): boolean {
    return isTeamWakeRoom(room) || isProjectWakeRoom(room);
  }

  /** A wake after a write or a relay, throttled per room. */
  request(room: string): void {
    if (this.holdsRoom(room)) this.throttle.request([room]);
  }

  /** Send one wake to the room now (a follower's wake, already throttled in its window). */
  sendNow(room: string): void {
    const joined = this.options.joinedSession();
    if (!joined || !this.holdsRoom(room)) return;
    joined.session.sendToRoom?.(room, presenceCheckNowEnvelope(), joined.selfUsername);
  }

  /** An inbound wake; `dialing`: this window holds the mesh and may relay it. */
  onInbound(wake: InboundWake, dialing: boolean): void {
    if (dialing) this.relay?.onInbound(wake);
  }

  dispose(): void {
    this.throttle.dispose();
  }
}
