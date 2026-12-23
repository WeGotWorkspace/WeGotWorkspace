/**
 * Which room a write wakes (Epic #2980, spec sections 3 and "How apps plug in"). A wake goes to
 * the room whose roster is the audience of the write; the server decides who is on each roster.
 */

/**
 * The Tier 0 wake room a live source declares (`tier0.wakeRoom` in `sources.ts`).
 * `own` is reserved: own devices waking each other waits for #2523 question 10, and nothing
 * sends to it.
 */
export type WakeRoomKind = "team" | "project" | "doc" | "meet" | "own";

export const WAKE_ROOM_KINDS: readonly WakeRoomKind[] = ["team", "project", "doc", "meet", "own"];

/** Presence room token of a Team (`groups.{slug}`; signaling prefixes `p_`). */
export function teamWakeRoom(teamSlug: string): string {
  return `groups.${teamSlug}`;
}

/** Presence room token of a Project (`projects.{id}`, #2841). */
export function projectWakeRoom(projectId: string): string {
  return `projects.${projectId}`;
}

/** Wake token of an open document's collab room (its `docsCollabRoomKey`). */
export function docWakeRoom(collabRoom: string): string {
  return `doc:${collabRoom}`;
}

export function isTeamWakeRoom(room: string): boolean {
  return room.startsWith("groups.");
}

export function isProjectWakeRoom(room: string): boolean {
  return room.startsWith("projects.");
}

/** What a write touched, as the app knows it after the write. */
export type WakeTarget =
  | { room: "team"; teamSlug: string }
  /**
   * A Project item. `teamSlug` is the Project's Team; it is woken too, so a member writer
   * reaches members without the Project open. A collaborator holds no Team room, so for them
   * only the Project room goes out (the send skips rooms this tab does not hold).
   */
  | { room: "project"; projectId: string; teamSlug: string | null }
  /** An open document or sheet: its collab room token. */
  | { room: "doc"; collabRoom: string }
  /** A call: its Meet room token. */
  | { room: "meet"; meetRoom: string }
  | { room: "own" };

/** The room tokens one write wakes, deduped and in a stable order. */
export function pickWakeRooms(targets: readonly WakeTarget[]): string[] {
  const rooms = new Set<string>();
  for (const target of targets) {
    switch (target.room) {
      case "team":
        if (target.teamSlug) rooms.add(teamWakeRoom(target.teamSlug));
        break;
      case "project":
        if (target.projectId) rooms.add(projectWakeRoom(target.projectId));
        if (target.teamSlug) rooms.add(teamWakeRoom(target.teamSlug));
        break;
      case "doc":
        if (target.collabRoom) rooms.add(docWakeRoom(target.collabRoom));
        break;
      case "meet":
        if (target.meetRoom) rooms.add(target.meetRoom);
        break;
      case "own":
        // Reserved (#2523 question 10): no room, the bell carries own-device edits.
        break;
    }
  }
  return [...rooms].sort();
}
