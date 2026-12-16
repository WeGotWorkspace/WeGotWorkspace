import { Observable } from "lib0/observable";
import { IndexeddbPersistence } from "y-indexeddb";
import type * as Y from "yjs";
import { keepsNoOfflineCopy } from "@/lib/api/wgw/external-account";
import {
  type DocsCollabEditorDatabase,
  migrateDocsCollabPathDatabaseToIdentity,
  migrateDocsCollabPendingSaveFromLegacy,
  resolveDocsCollabEditorDatabase,
} from "./docs-collab-persistence";

/**
 * A collab room's store that lives in memory only, for an external account (Epic #2840 chunk F):
 * the same surface the editor uses on a y-indexeddb store (`name`, `whenSynced`, the
 * pending-save marker, `destroy`), with nothing written to IndexedDB.
 */
class MemoryCollabPersistence extends Observable<string> {
  readonly name: string;
  readonly doc: Y.Doc;
  synced = true;
  readonly whenSynced: Promise<this>;
  private readonly values = new Map<string | number | ArrayBuffer | Date, unknown>();

  constructor(name: string, doc: Y.Doc) {
    super();
    this.name = name;
    this.doc = doc;
    this.whenSynced = Promise.resolve(this);
  }

  async get(key: string | number | ArrayBuffer | Date): Promise<unknown> {
    return this.values.get(key);
  }

  async set(key: string | number | ArrayBuffer | Date, value: unknown): Promise<unknown> {
    this.values.set(key, value);
    return value;
  }

  async del(key: string | number | ArrayBuffer | Date): Promise<undefined> {
    this.values.delete(key);
    return undefined;
  }

  async destroy(): Promise<void> {
    this.values.clear();
    super.destroy();
  }

  async clearData(): Promise<void> {
    await this.destroy();
  }
}

/** Opens a room's store: in memory for an external account, y-indexeddb otherwise. */
export function openCollabRoomPersistence(name: string, doc: Y.Doc): IndexeddbPersistence {
  if (!keepsNoOfflineCopy()) return new IndexeddbPersistence(name, doc);
  return new MemoryCollabPersistence(name, doc) as unknown as IndexeddbPersistence;
}

/** True for a store that never reached IndexedDB, so nothing can be read back from it by name. */
export function isMemoryCollabPersistence(persistence: unknown): boolean {
  return persistence instanceof MemoryCollabPersistence;
}

/**
 * The room's device database, or an in-memory stand-in for an external account, which keeps no
 * copy on the device (#2840 chunk F).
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
