import type { PresenceEnvelope } from "@/presence-core/src/presence-types";
import { projectWakeRoom } from "@/lib/live/wake/wake-rooms";

/** Logical room token for a Project's presence room (`p_projects.{id}`, #2841). */
export const PROJECT_ROOM_PREFIX = "projects.";

/** A member leaves a Project room this long after the last view of the Project closed. */
export const PROJECT_ROOM_LINGER_MS = 30_000;

export function presenceProjectRoom(projectId: string): string {
  return projectWakeRoom(projectId);
}

export function isProjectRoom(room: string): boolean {
  return room.startsWith(PROJECT_ROOM_PREFIX);
}

/** The Project fields the room plan reads. */
export type ProjectRoomSource = {
  id: string;
  teamSlug: string;
  hasCollaborators: boolean;
  archived: boolean;
  resources: { channelId: string | null };
};

export type ProjectRoomPlan = {
  /** Project rooms to hold now, sorted. */
  rooms: string[];
  /** Project channel id → its Project room, for every Project that has a room at all. */
  channelRooms: Map<string, string>;
};

/**
 * Which Project rooms this user holds (#2841 chunk D-apps). A Project has a room only while it
 * has collaborators. A collaborator (the Project's Team is not one of their own) holds every such
 * room while signed in: it is their only presence. A member holds one only while a view of that
 * Project is open (`wantedProjectIds`); their Team room covers the rest.
 */
export function planProjectRooms(
  projects: readonly ProjectRoomSource[],
  ownTeamSlugs: ReadonlySet<string>,
  wantedProjectIds: ReadonlySet<string>,
): ProjectRoomPlan {
  const rooms = new Set<string>();
  const channelRooms = new Map<string, string>();
  for (const project of projects) {
    if (!project.hasCollaborators || project.archived) continue;
    const room = presenceProjectRoom(project.id);
    if (project.resources.channelId) channelRooms.set(project.resources.channelId, room);
    if (!ownTeamSlugs.has(project.teamSlug) || wantedProjectIds.has(project.id)) rooms.add(room);
  }
  return { rooms: [...rooms].sort(), channelRooms };
}

/** The channel an envelope is about, when it is scoped to one. */
function channelOf(envelope: PresenceEnvelope): string | null {
  switch (envelope.kind) {
    case "typing":
      return envelope.channel ?? null;
    case "channel-message":
      return envelope.message.channelId;
    case "channel-message-patch":
    case "channel-message-destroy":
    case "channel-reaction":
    case "call-active":
      return envelope.channel;
    default:
      return null;
  }
}

/**
 * The rooms a broadcast goes to. Team rooms get what they always got. A Project room gets the
 * sender's online/away status and the events of its own Project channel, nothing else: no
 * Team-wide chat or typing, no other channel. A member's Project-channel event goes to their
 * Team rooms and the Project room, so Team members without the Project open still get it;
 * receivers drop the second copy ({@link PresenceEnvelopeDedupe}).
 */
export function roomsForBroadcast(
  envelope: PresenceEnvelope,
  rooms: readonly string[],
  channelRooms: ReadonlyMap<string, string>,
): string[] {
  const teamRooms = rooms.filter((room) => !isProjectRoom(room));
  if (envelope.kind === "presence") return [...rooms];
  const channel = channelOf(envelope);
  const projectRoom = channel === null ? undefined : channelRooms.get(channel);
  if (projectRoom !== undefined && rooms.includes(projectRoom)) return [...teamRooms, projectRoom];
  return teamRooms;
}

/** How long a copy of the same envelope from the same user counts as a duplicate. */
export const PRESENCE_DEDUPE_WINDOW_MS = 2_000;

/**
 * Drops the second copy of an envelope a user sent to two rooms this tab shares with them (the
 * Team room and a Project room). Keyed on sender and content, within a short window; a copy over
 * the same room is never dropped, so a real repeat (typing again) still arrives.
 */
export class PresenceEnvelopeDedupe {
  private readonly seen = new Map<string, { room: string; at: number }>();

  constructor(private readonly now: () => number = Date.now) {}

  /** True when this envelope should be applied. */
  accept(sender: string, room: string, envelope: PresenceEnvelope): boolean {
    // Presence copies belong to different peer ids (one per room); each must be applied.
    if (envelope.kind === "presence") return true;
    const at = this.now();
    for (const [key, entry] of this.seen) {
      if (at - entry.at > PRESENCE_DEDUPE_WINDOW_MS) this.seen.delete(key);
    }
    const key = `${sender.trim().toLowerCase()}\n${JSON.stringify(envelope)}`;
    const previous = this.seen.get(key);
    if (previous !== undefined && previous.room !== room) return false;
    this.seen.set(key, { room, at });
    return true;
  }
}

/**
 * Keeps a Project room for {@link PROJECT_ROOM_LINGER_MS} after it leaves the plan, so a member
 * switching views does not leave and rejoin. A room planned again within that time stays joined.
 */
export class ProjectRoomLinger {
  private readonly leaving = new Map<string, ReturnType<typeof setTimeout>>();

  private planned: string[] = [];

  constructor(private readonly onChange: (rooms: string[]) => void) {}

  /** The rooms held now: the plan plus rooms still lingering, sorted. */
  rooms(): string[] {
    return [...new Set([...this.planned, ...this.leaving.keys()])].sort();
  }

  update(planned: readonly string[]): void {
    const next = new Set(planned);
    const before = this.rooms();
    for (const room of this.planned) {
      if (next.has(room) || this.leaving.has(room)) continue;
      this.leaving.set(
        room,
        setTimeout(() => {
          this.leaving.delete(room);
          this.onChange(this.rooms());
        }, PROJECT_ROOM_LINGER_MS),
      );
    }
    for (const room of next) {
      const timer = this.leaving.get(room);
      if (timer === undefined) continue;
      clearTimeout(timer);
      this.leaving.delete(room);
    }
    this.planned = [...next].sort();
    const after = this.rooms();
    if (after.join("\n") !== before.join("\n")) this.onChange(after);
  }

  /** A collaborator who lost a Project leaves at once: no linger for a room that refused us. */
  dropNow(room: string): void {
    const before = this.rooms();
    this.planned = this.planned.filter((planned) => planned !== room);
    const timer = this.leaving.get(room);
    if (timer !== undefined) clearTimeout(timer);
    this.leaving.delete(room);
    const after = this.rooms();
    if (after.join("\n") !== before.join("\n")) this.onChange(after);
  }

  stop(): void {
    for (const timer of this.leaving.values()) clearTimeout(timer);
    this.leaving.clear();
  }
}
