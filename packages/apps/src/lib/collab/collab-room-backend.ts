import { Observable } from "lib0/observable";
import { IndexeddbPersistence } from "y-indexeddb";
import * as Y from "yjs";
import { keepsNoOfflineCopy } from "@/lib/api/wgw/external-account";
import { announceMemoryTab } from "@/lib/offline/core/memory-tab-presence";
import {
  readStoragePolicyState,
  storagePolicy,
  type StorageApp,
} from "@/lib/offline/core/storage-policy";
import { setUnsavedInMemory } from "@/lib/offline/core/unsaved-in-memory";
import { PENDING_SERVER_SAVE_KEY } from "./pending-server-save-key";

/**
 * Where a collab room's Yjs state lives (#2642). Every call site names its app and asks here,
 * and the storage policy of that app picks the backend: y-indexeddb for `full` and `lean`, this
 * tab's memory for `off`. An external account keeps nothing on the device either (Epic #2840),
 * so it always gets memory. Call sites never branch on the mode.
 */

type CustomKey = string | number | ArrayBuffer | Date;

type MemoryRoom = {
  /** Merged Yjs state of every update the room has seen, like the update log of y-indexeddb. */
  update: Uint8Array | null;
  values: Map<CustomKey, unknown>;
};

const rooms = new Map<string, MemoryRoom>();

/** Stores an editor still has open on a memory room: they follow the room when it is raised. */
const livePersistences = new Set<MemoryCollabPersistence>();

const roomKey = (app: StorageApp, name: string) => `${app}\u0000${name}`;

/**
 * Whether rooms of this app stay out of IndexedDB: mode `off`, an external account, or a shared
 * device profile. A shared device persists no collab room whatever mode an app was raised to.
 */
export function collabRoomsInMemory(app: StorageApp): boolean {
  return collabRoomsPinnedToMemory(app) || storagePolicy(app).mode === "off";
}

/**
 * Rooms that stay in memory whatever the mode: an external account, or a shared device. A mode
 * raise never copies them to disk, and discarding them is not part of a raise.
 */
export function collabRoomsPinnedToMemory(app: StorageApp): boolean {
  const policy = storagePolicy(app);
  // Until "Whose device is this?" is answered nothing goes to disk either.
  return (
    keepsNoOfflineCopy() ||
    policy.profile === "shared" ||
    readStoragePolicyState().pendingAnswer === true
  );
}

function reportUnsaved(app: StorageApp): void {
  let pending = 0;
  for (const [key, room] of rooms) {
    if (key.startsWith(`${app}\u0000`) && room.values.get(PENDING_SERVER_SAVE_KEY)) pending += 1;
  }
  setUnsavedInMemory(app, "collab", pending);
}

/**
 * A room's store that lives in memory only: the surface the editor uses on a y-indexeddb store
 * (`name`, `whenSynced`, `get`/`set`/`del` of custom values such as the pending-save marker,
 * `destroy`, `clearData`), with nothing written to IndexedDB. Another store opened on the same
 * name in this tab sees the same state, as two y-indexeddb stores on one database would.
 */
class MemoryCollabPersistence extends Observable<string> {
  readonly name: string;
  readonly doc: Y.Doc;
  readonly app: StorageApp;
  synced = false;
  readonly whenSynced: Promise<this>;
  private readonly onUpdate: (update: Uint8Array, origin: unknown) => void;
  /** Set once the app left `off`: the room then lives in y-indexeddb and this store forwards. */
  private durable: IndexeddbPersistence | null = null;
  /** Set when sign-out wiped the room: this store no longer holds or recreates anything. */
  wiped = false;

  constructor(app: StorageApp, name: string, doc: Y.Doc) {
    super();
    this.app = app;
    this.name = name;
    this.doc = doc;
    const room = this.room();
    if (room.update) Y.applyUpdate(doc, room.update, this);
    const own = Y.encodeStateAsUpdate(doc);
    room.update = room.update ? Y.mergeUpdates([room.update, own]) : own;
    this.onUpdate = (update, origin) => {
      if (origin === this || this.durable) return;
      const current = this.room();
      current.update = current.update ? Y.mergeUpdates([current.update, update]) : update;
    };
    doc.on("update", this.onUpdate);
    livePersistences.add(this);
    this.synced = true;
    this.whenSynced = Promise.resolve(this);
    void Promise.resolve().then(() => this.emit("synced", [this]));
  }

  private room(): MemoryRoom {
    const key = roomKey(this.app, this.name);
    let room = rooms.get(key);
    if (!room) {
      room = { update: null, values: new Map() };
      rooms.set(key, room);
    }
    return room;
  }

  /** Stop following the doc: the room was wiped, so a later edit must not bring it back. */
  detach(): void {
    this.wiped = true;
    this.doc.off("update", this.onUpdate);
  }

  /**
   * The app left `off` while an editor holds this store: attach y-indexeddb to the same doc, so
   * the edits that follow reach the durable room, and wait until it has stored the doc's state.
   */
  async moveToDurable(): Promise<void> {
    if (this.durable) return;
    const durable = new IndexeddbPersistence(this.name, this.doc);
    await durable.whenSynced;
    for (const [key, value] of this.room().values)
      await durable.set(key as string, value as string);
    this.durable = durable;
  }

  async get(key: CustomKey): Promise<unknown> {
    if (this.durable) return this.durable.get(key as string);
    if (this.wiped) return undefined;
    return this.room().values.get(key);
  }

  async set(key: CustomKey, value: unknown): Promise<unknown> {
    if (this.durable) return this.durable.set(key as string, value as string);
    if (this.wiped) return value;
    this.room().values.set(key, value);
    if (key === PENDING_SERVER_SAVE_KEY) reportUnsaved(this.app);
    return value;
  }

  async del(key: CustomKey): Promise<undefined> {
    if (this.durable) {
      await this.durable.del(key as string);
      return undefined;
    }
    if (this.wiped) return undefined;
    this.room().values.delete(key);
    if (key === PENDING_SERVER_SAVE_KEY) reportUnsaved(this.app);
    return undefined;
  }

  async destroy(): Promise<void> {
    livePersistences.delete(this);
    this.doc.off("update", this.onUpdate);
    await this.durable?.destroy();
    super.destroy();
  }

  async clearData(): Promise<void> {
    const durable = this.durable;
    await this.destroy();
    await durable?.clearData();
    rooms.delete(roomKey(this.app, this.name));
    reportUnsaved(this.app);
  }
}

/** Opens a room's store for an app: memory when its policy says `off`, y-indexeddb otherwise. */
export function openCollabPersistence(
  app: StorageApp,
  name: string,
  doc: Y.Doc,
): IndexeddbPersistence {
  if (!collabRoomsInMemory(app)) return new IndexeddbPersistence(name, doc);
  announceMemoryTab();
  return new MemoryCollabPersistence(app, name, doc) as unknown as IndexeddbPersistence;
}

/**
 * True for a store whose room sign-out wiped. An editor still holding its doc must not upload it:
 * the token it would fetch belongs to whoever signs in next.
 */
export function isWipedCollabPersistence(persistence: unknown): boolean {
  return persistence instanceof MemoryCollabPersistence && persistence.wiped;
}

/** True for a store that never reached IndexedDB, so nothing can be read back from it by name. */
export function isMemoryCollabPersistence(persistence: unknown): boolean {
  return persistence instanceof MemoryCollabPersistence;
}

/**
 * Rooms that already exist for an app. `null` when `indexedDB.databases` is missing or rejects;
 * callers then open a name without an existence check. Memory knows exactly what it holds.
 */
export async function listCollabRoomNames(app: StorageApp): Promise<ReadonlySet<string> | null> {
  if (collabRoomsInMemory(app)) return new Set(memoryCollabRoomNames(app));
  if (typeof indexedDB === "undefined" || typeof indexedDB.databases !== "function") return null;
  try {
    const rows = await indexedDB.databases();
    return new Set(rows.flatMap((row) => (row.name ? [row.name] : [])));
  } catch {
    return null;
  }
}

/** Forget a room's device copy, whichever backend holds it. */
export async function deleteCollabRoom(app: StorageApp, name: string): Promise<void> {
  if (collabRoomsInMemory(app)) {
    rooms.delete(roomKey(app, name));
    reportUnsaved(app);
    return;
  }
  if (typeof indexedDB === "undefined") return;
  indexedDB.deleteDatabase(name);
}

/** Names of the rooms an app holds in this tab's memory. */
export function memoryCollabRoomNames(app: StorageApp): string[] {
  const prefix = `${app}\u0000`;
  return [...rooms.keys()]
    .filter((key) => key.startsWith(prefix))
    .map((k) => k.slice(prefix.length));
}

export type MemoryCollabRoomSnapshot = {
  name: string;
  update: Uint8Array | null;
  values: [CustomKey, unknown][];
};

/** What a memory room holds, for copying it into the durable backend. */
export function readMemoryCollabRooms(app: StorageApp): MemoryCollabRoomSnapshot[] {
  return memoryCollabRoomNames(app).map((name) => {
    const room = rooms.get(roomKey(app, name))!;
    return { name, update: room.update, values: [...room.values] };
  });
}

async function mergeRoomIntoDurable(name: string, room: MemoryRoom): Promise<void> {
  const doc = new Y.Doc();
  const persistence = new IndexeddbPersistence(name, doc);
  try {
    await persistence.whenSynced;
    if (room.update) Y.applyUpdate(doc, room.update);
    for (const [key, value] of room.values) await persistence.set(key as string, value as string);
  } finally {
    await persistence.destroy();
    doc.destroy();
  }
}

/**
 * Drop what an app holds in memory, once it is safe in the durable backend. A room an editor
 * still has open moves to y-indexeddb with that editor first, so its next keystroke and its
 * pending-save marker are not written to a memory room nobody reads any more.
 */
export async function discardMemoryCollabRooms(app: StorageApp): Promise<void> {
  // A shared device persists no room, so a raised mode never moves one to disk.
  if (collabRoomsPinnedToMemory(app)) return;
  const live = [...livePersistences].filter((persistence) => persistence.app === app);
  await Promise.all(live.map((persistence) => persistence.moveToDurable()));
  const liveNames = new Set(live.map((persistence) => persistence.name));
  // A room nobody holds open may have changed since the last copy (a closed editor's later
  // updates, a room opened during the raise): merge it in, like the copy does, before it goes.
  for (const name of memoryCollabRoomNames(app)) {
    if (liveNames.has(name)) continue;
    await mergeRoomIntoDurable(name, rooms.get(roomKey(app, name))!);
  }
  for (const name of memoryCollabRoomNames(app)) rooms.delete(roomKey(app, name));
  reportUnsaved(app);
}

/**
 * Drop every in-memory room without copying it anywhere: sign-out discards them. Unlike
 * `discardMemoryCollabRooms` this never writes to the durable backend.
 */
export function clearMemoryCollabRooms(): void {
  const apps = new Set<StorageApp>();
  for (const key of rooms.keys()) apps.add(key.split("\u0000")[0] as StorageApp);
  rooms.clear();
  // An editor that is still open must not write its next update back into a wiped room.
  for (const persistence of livePersistences) persistence.detach();
  livePersistences.clear();
  for (const app of apps) reportUnsaved(app);
}

/** For unit tests only. */
export function resetMemoryCollabRoomsForTests(): void {
  rooms.clear();
  livePersistences.clear();
  for (const app of ["docs", "notes"] as const) reportUnsaved(app);
}
