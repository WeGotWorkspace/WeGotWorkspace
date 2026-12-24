import type { IndexeddbPersistence } from "y-indexeddb";
import type * as Y from "yjs";
import { keepsNoOfflineCopy } from "@/lib/api/wgw/external-account";
import type { StorageApp } from "@/lib/offline/core/storage-policy";
import {
  isMemoryCollabPersistence,
  isWipedCollabPersistence,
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
 * y-indexeddb otherwise. The room belongs to `app` (Docs unless the editor is Notes' or Tasks'),
 * so the editor and that app's background sweeps look in the same backend.
 */
export function openCollabRoomPersistence(
  name: string,
  doc: Y.Doc,
  app: StorageApp = "docs",
): IndexeddbPersistence {
  return openCollabPersistence(app, name, doc);
}

/**
 * The room's device database name, or an in-memory stand-in for an external account, which keeps
 * no copy on the device and never promotes (#2840 chunk F). An app in mode `off` keeps the real
 * name: its memory room is copied under that name when the mode goes up, so a reload after the
 * raise opens the same room.
 */
export async function resolveCollabRoomDatabase(
  room: string,
  nodeId?: string,
): Promise<DocsCollabEditorDatabase> {
  if (!keepsNoOfflineCopy()) return resolveDocsCollabEditorDatabase(room, nodeId);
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

export { isMemoryCollabPersistence, isWipedCollabPersistence };
