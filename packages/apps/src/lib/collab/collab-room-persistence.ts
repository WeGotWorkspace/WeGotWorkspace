import type { IndexeddbPersistence } from "y-indexeddb";
import type * as Y from "yjs";
import {
  collabRoomsInMemory,
  isMemoryCollabPersistence,
  openCollabPersistence,
} from "./collab-room-backend";
import {
  type DocsCollabEditorDatabase,
  migrateDocsCollabPathDatabaseToIdentity,
  migrateDocsCollabPendingSaveFromLegacy,
  resolveDocsCollabEditorDatabase,
} from "./docs-collab-persistence";

/**
 * Opens a room's store: in memory for an external account or an app in mode `off` (#2642),
 * y-indexeddb otherwise. The room belongs to Docs.
 */
export function openCollabRoomPersistence(name: string, doc: Y.Doc): IndexeddbPersistence {
  return openCollabPersistence("docs", name, doc);
}

/**
 * The room's device database, or an in-memory stand-in for an external account, which keeps no
 * copy on the device (#2840 chunk F).
 */
export async function resolveCollabRoomDatabase(
  room: string,
  nodeId?: string,
): Promise<DocsCollabEditorDatabase> {
  if (!collabRoomsInMemory("docs")) return resolveDocsCollabEditorDatabase(room, nodeId);
  return { name: `memory:${room}`, room, nodeId, release: () => undefined };
}

/**
 * Moves an older device copy into the room's store: by id, the path-keyed copy (unless another
 * tab still has it open); by path, a legacy pending save. An in-memory room has nothing to move.
 */
export async function migrateCollabRoomCopy(
  room: string,
  database: DocsCollabEditorDatabase,
  persistence: IndexeddbPersistence,
): Promise<void> {
  if (isMemoryCollabPersistence(persistence)) return;
  if (database.nodeId) await migrateDocsCollabPathDatabaseToIdentity(room, persistence);
  else await migrateDocsCollabPendingSaveFromLegacy(room, persistence);
}

export { isMemoryCollabPersistence };
