const STORAGE_KEY = "wgw:collab-pending-rooms";

/** The lock an open editor holds for its room, and a background save tries. */
export function collabUploadLockName(databaseName: string): string {
  return `wgw-collab-upload:${databaseName}`;
}

interface PendingState {
  rooms: Set<string>;
  // Counts every set call per room, also those that change nothing, so a reader can tell
  // that someone, in any tab, wrote the room while it was reading elsewhere.
  revisions: Record<string, number>;
}

let memoryFallback: PendingState | null = null;

function readState(withRevisions = true): PendingState {
  if (memoryFallback) return memoryFallback;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    // A plain array is the older format: every room has counter 0.
    const list: unknown = Array.isArray(parsed) ? parsed : (parsed as { rooms?: unknown })?.rooms;
    const rooms = new Set(Array.isArray(list) ? list.filter((v) => typeof v === "string") : []);
    const revisions: Record<string, number> = {};
    const stored =
      withRevisions && !Array.isArray(parsed)
        ? (parsed as { revisions?: unknown })?.revisions
        : null;
    if (stored && typeof stored === "object") {
      for (const [room, n] of Object.entries(stored)) {
        if (typeof n === "number") revisions[room] = n;
      }
    }
    return { rooms, revisions };
  } catch {
    memoryFallback = { rooms: new Set<string>(), revisions: {} };
    return memoryFallback;
  }
}

function writeState(state: PendingState): void {
  if (memoryFallback) {
    memoryFallback = state;
    return;
  }
  try {
    window.localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({ rooms: [...state.rooms], revisions: state.revisions }),
    );
  } catch {
    memoryFallback = state;
  }
}

/**
 * Records, in one shared place (local storage, so other tabs see it), which
 * collab rooms hold a deferred server save. The Notes list reads this instead
 * of opening one y-indexeddb database per note on every poll (#1714).
 */
export function setCollabRoomPendingServerSave(room: string, pending: boolean): void {
  if (!room || typeof window === "undefined") return;
  const state = readState();
  state.revisions[room] = (state.revisions[room] ?? 0) + 1;
  if (pending) state.rooms.add(room);
  else state.rooms.delete(room);
  writeState(state);
}

/** One room for {@link setCollabRoomsPendingServerSave}. */
export interface CollabRoomPendingUpdate {
  room: string;
  pending: boolean;
  /** Apply only while the room's revision still equals this; a changed one means someone wrote the room since. */
  ifRevision?: number;
}

/**
 * The batch form of {@link setCollabRoomPendingServerSave}: one read and one write of
 * the shared record for any number of rooms. Each applied room counts one revision,
 * exactly as one set call would.
 */
export function setCollabRoomsPendingServerSave(updates: Iterable<CollabRoomPendingUpdate>): void {
  if (typeof window === "undefined") return;
  const state = readState();
  let changed = false;
  for (const { room, pending, ifRevision } of updates) {
    if (!room) continue;
    const revision = state.revisions[room] ?? 0;
    if (ifRevision !== undefined && revision !== ifRevision) continue;
    state.revisions[room] = revision + 1;
    if (pending) state.rooms.add(room);
    else state.rooms.delete(room);
    changed = true;
  }
  if (changed) writeState(state);
}

export function isCollabRoomPendingServerSave(room: string): boolean {
  if (!room || typeof window === "undefined") return false;
  return readState(false).rooms.has(room);
}

/** One read of every pending room, for callers that test many rooms in a loop. */
export function readCollabPendingRooms(): ReadonlySet<string> {
  if (typeof window === "undefined") return new Set<string>();
  return readState(false).rooms;
}

/** One read of every room's revision, for callers that compare many rooms later. */
export function readCollabPendingRevisions(): Readonly<Record<string, number>> {
  if (typeof window === "undefined") return {};
  return { ...readState().revisions };
}
