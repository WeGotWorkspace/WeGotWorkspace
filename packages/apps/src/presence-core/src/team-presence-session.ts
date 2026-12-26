import { hasSignalErrorCode } from "@/lib/rtc/signaling/error-code";
import type { RtcPeerDescriptor } from "@/lib/rtc/types";
import type {
  PresenceEnvelope,
  PresenceMeshEvent,
  PresenceMeshSession,
} from "@/presence-core/src/presence-types";

/** One Team's presence room, as the composite session drives it. */
export type TeamRoomSession = PresenceMeshSession & {
  /** This tab's peer in the room, once joined (leave beacon). */
  ownPeers(): { room: string; peerId: string }[];
  /** Stretch the slow steady polls; see `PresenceRtcSession.setSteadyScale`. */
  setSteadyScale(scale: number): void;
};

export type TeamPresenceSessionOptions = {
  createRoomSession: (room: string) => TeamRoomSession;
  /** Called when a room is given up for good (Team left, session stopped), before its leave resolves. */
  onRoomRemoved?: (room: string) => void;
  /**
   * The rooms a broadcast goes to, out of the rooms held (#2841: Project rooms get only status
   * and their own channel's events). Default: every room.
   */
  route?: (envelope: PresenceEnvelope, rooms: readonly string[]) => string[];
  /** Drops the second copy of an envelope that reached this tab over two rooms. */
  acceptEnvelope?: (sender: string, room: string, envelope: PresenceEnvelope) => boolean;
};

/** `PrincipalSignalingService::MAX_PEERS_PER_ROOM`: the server refuses the next browser. */
const PRESENCE_ROOM_MAX_PEERS = 32;

type RoomEntry = {
  session: TeamRoomSession;
  unsubscribe: () => void;
};

/**
 * Presence over one room per own Team (#1921). The presence store sees one
 * session: peers of every room in one list, so its roster merges them by
 * username like the tabs of one user. `setRooms` follows the Team list; rooms
 * added after `join` are joined at once, removed rooms are left.
 *
 * All rooms together poll at most twice as often as one room: each room's slow
 * steady cadence is stretched by `max(1, rooms / 2)`.
 */
export class TeamPresenceSession implements PresenceMeshSession {
  private readonly rooms = new Map<string, RoomEntry>();

  private readonly listeners = new Set<(event: PresenceMeshEvent) => void>();

  /** Display name once `join` was called; rooms added later join with it. */
  private joinName: string | null = null;

  private left = false;

  /** Rooms the server refused this browser with `room_full`; kept until a join succeeds again. */
  private readonly refusedFull = new Set<string>();

  constructor(private readonly options: TeamPresenceSessionOptions) {}

  /** Room tokens (`groups.{slug}`, `projects.{id}`) currently held, sorted. */
  roomNames(): string[] {
    return [...this.rooms.keys()].sort();
  }

  /** Follow the Team list: join new rooms, leave rooms of Teams the user left. */
  setRooms(next: readonly string[]): void {
    if (this.left) return;
    const wanted = new Set(next);
    let changed = false;
    for (const room of [...this.rooms.keys()]) {
      if (wanted.has(room)) continue;
      void this.removeRoom(room);
      changed = true;
    }
    for (const room of [...this.refusedFull]) {
      if (wanted.has(room)) continue;
      this.refusedFull.delete(room);
      changed = true;
    }
    for (const room of wanted) {
      if (this.rooms.has(room)) continue;
      this.addRoom(room);
      changed = true;
    }
    if (!changed) return;
    this.applySteadyScale();
    this.emit({ type: "roster" });
  }

  /**
   * A room is at the peer cap (its roster plus this browser's own peer), or refused this browser:
   * a colleague who could not join is not on the roster, so no wake reaches them (#2523 section 8).
   */
  roomFull(): boolean {
    if (this.refusedFull.size > 0) return true;
    for (const { session } of this.rooms.values()) {
      if (session.getRoomPeers().length + 1 >= PRESENCE_ROOM_MAX_PEERS) return true;
    }
    return false;
  }

  async join(name: string): Promise<{ peerId: string; superseded?: true }> {
    this.joinName = name;
    const entries = [...this.rooms.values()];
    if (entries.length === 0) return { peerId: "" };
    const results = await Promise.allSettled(entries.map((entry) => entry.session.join(name)));
    // A room that refused the join is dropped, so the next Team-list check adds it again.
    results.forEach((result, index) => {
      if (result.status === "rejected") this.noteJoinFailed(entries[index].session, result.reason);
      else this.clearRefused(entries[index].session);
    });
    const joined = results.flatMap((result) =>
      result.status === "fulfilled" && !result.value.superseded ? [result.value] : [],
    );
    if (joined.length > 0) return { peerId: joined[0].peerId };
    if (results.every((result) => result.status === "fulfilled")) {
      return { peerId: "", superseded: true };
    }
    const failed = results.find((result) => result.status === "rejected");
    throw failed && failed.status === "rejected" ? failed.reason : new Error("join failed");
  }

  async leave(): Promise<void> {
    this.left = true;
    this.joinName = null;
    this.refusedFull.clear();
    const rooms = [...this.rooms.keys()];
    await Promise.all(rooms.map((room) => this.removeRoom(room)));
  }

  broadcast(envelope: PresenceEnvelope): void {
    const rooms = this.roomNames();
    const targets = this.options.route ? this.options.route(envelope, rooms) : rooms;
    for (const room of targets) this.rooms.get(room)?.session.broadcast(envelope);
  }

  sendTo(peerId: string, envelope: PresenceEnvelope): void {
    this.roomOfPeer(peerId)?.sendTo(peerId, envelope);
  }

  getRoomPeers(): RtcPeerDescriptor[] {
    return [...this.rooms.values()].flatMap(({ session }) => session.getRoomPeers());
  }

  /**
   * The user's peers in the first room (by name) where one is linked, else in the
   * first room that lists any: one copy per tab, over a channel that is open.
   */
  peersForUsername(username: string): RtcPeerDescriptor[] {
    const key = username.trim().toLowerCase();
    let fallback: RtcPeerDescriptor[] = [];
    for (const room of this.roomNames()) {
      const session = this.rooms.get(room)!.session;
      const peers = session
        .getRoomPeers()
        .filter((peer) => (peer.user ?? "").trim().toLowerCase() === key);
      if (peers.length === 0) continue;
      if (peers.some((peer) => session.isLinked(peer.id))) return peers;
      if (fallback.length === 0) fallback = peers;
    }
    return fallback;
  }

  sendToRoom(room: string, envelope: PresenceEnvelope, selfUsername: string): void {
    const session = this.rooms.get(room)?.session;
    if (!session) return;
    const self = selfUsername.trim().toLowerCase();
    for (const peer of session.getRoomPeers()) {
      const username = (peer.user ?? "").trim().toLowerCase();
      if (username === "" || username === self || !session.isLinked(peer.id)) continue;
      session.sendTo(peer.id, envelope);
    }
  }

  hasPeerInRoom(room: string, username: string): boolean {
    const key = username.trim().toLowerCase();
    const session = this.rooms.get(room)?.session;
    return (
      session?.getRoomPeers().some((peer) => (peer.user ?? "").trim().toLowerCase() === key) ??
      false
    );
  }

  isLinked(peerId: string): boolean {
    return this.roomOfPeer(peerId)?.isLinked(peerId) ?? false;
  }

  ownPeers(): { room: string; peerId: string }[] {
    return [...this.rooms.values()].flatMap(({ session }) => session.ownPeers());
  }

  onEvent(listener: (event: PresenceMeshEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private addRoom(room: string): void {
    const session = this.options.createRoomSession(room);
    const unsubscribe = session.onEvent((event) => {
      if (event.type === "envelope" && this.options.acceptEnvelope) {
        const sender =
          session.getRoomPeers().find((peer) => peer.id === event.peerId)?.user ?? event.peerId;
        if (!this.options.acceptEnvelope(sender, room, event.envelope)) return;
      }
      this.emit(event.type === "envelope" ? { ...event, room } : event);
    });
    this.rooms.set(room, { session, unsubscribe });
    if (this.joinName !== null) {
      void session
        .join(this.joinName)
        .then(() => this.clearRefused(session))
        .catch((error: unknown) => this.noteJoinFailed(session, error));
    }
  }

  private roomOf(session: TeamRoomSession): string | null {
    for (const [room, entry] of this.rooms) if (entry.session === session) return room;
    return null;
  }

  private clearRefused(session: TeamRoomSession): void {
    const room = this.roomOf(session);
    if (room !== null && this.refusedFull.delete(room)) this.emit({ type: "roster" });
  }

  private noteJoinFailed(session: TeamRoomSession, error: unknown): void {
    const room = this.roomOf(session);
    if (room !== null && hasSignalErrorCode(error, "room_full")) {
      this.refusedFull.add(room);
    }
    void this.dropIfCurrent(session);
  }

  private async dropIfCurrent(session: TeamRoomSession): Promise<void> {
    for (const [room, entry] of this.rooms) {
      if (entry.session !== session) continue;
      await this.removeRoom(room);
      this.applySteadyScale();
      this.emit({ type: "roster" });
      return;
    }
  }

  private async removeRoom(room: string): Promise<void> {
    const entry = this.rooms.get(room);
    if (!entry) return;
    this.rooms.delete(room);
    entry.unsubscribe();
    // Before the await: a room re-added meanwhile must not lose its fresh links to this call.
    this.options.onRoomRemoved?.(room);
    await entry.session.leave();
  }

  private applySteadyScale(): void {
    const scale = Math.max(1, this.rooms.size / 2);
    for (const { session } of this.rooms.values()) session.setSteadyScale(scale);
  }

  private roomOfPeer(peerId: string): TeamRoomSession | null {
    for (const { session } of this.rooms.values()) {
      if (session.getRoomPeers().some((peer) => peer.id === peerId)) return session;
    }
    return null;
  }

  private emit(event: PresenceMeshEvent): void {
    for (const listener of this.listeners) listener(event);
  }
}
