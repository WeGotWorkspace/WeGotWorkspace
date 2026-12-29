/**
 * @vitest-environment jsdom
 *
 * Contract of the storage policy (#2642): synced user data reaches IndexedDB, y-indexeddb and
 * localStorage only through the policy gate. The behavioral half runs every registered domain
 * and every app in `off` against spies; the allowlist half pins the few modules that may open
 * a durable store at all.
 */
import "fake-indexeddb/auto";
import Dexie from "dexie";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import {
  listCollabRoomNames,
  openCollabPersistence,
  resetMemoryCollabRoomsForTests,
} from "@/lib/collab/collab-room-backend";
import { writeMeta } from "@/lib/offline/core/meta-store";
import {
  memoryOfflineDatabases,
  offlineAccountKeyFromUsername,
  offlineDbForAccount,
  offlineDomainTableNames,
  registeredOfflineDomains,
  resetMemoryOfflineDatabasesForTests,
  resetOfflineDatabaseCache,
} from "@/lib/offline/core/offline-db";
import { wipeOfflineAccountData } from "@/lib/offline/core/offline-wipe";
import { WIPEABLE_OFFLINE_DOMAINS } from "@/lib/offline/core/offline-wipe-domain";
import { enqueueOutboxMutation } from "@/lib/offline/core/outbox-store";
import {
  appForOfflineDomain,
  setDeviceProfile,
  setStorageMode,
  STORAGE_APPS,
} from "@/lib/offline/core/storage-policy";
import { resetUnsavedInMemoryForTests } from "@/lib/offline/core/unsaved-in-memory";

// Every domain schema registers itself at import; the wipe loads the same list.
import "@/lib/offline/drive/drive-schema";
import "@/lib/offline/docs/docs-schema";
import "@/lib/offline/notes/notes-schema";
import "@/lib/offline/tasks/tasks-schema";
import "@/lib/offline/contacts/contacts-schema";
import "@/lib/offline/calendars/calendars-schema";
import "@/lib/offline/meet-chat/meet-chat-schema";
import "@/lib/offline/versions/versions-schema";
import "@/lib/offline/mail/mail-schema";

const username = "gate-user";
const accountKey = offlineAccountKeyFromUsername(username);
/** The only localStorage keys a write may touch while an app is `off`. */
const POLICY_KEY_PREFIX = "wgw.device.";

async function databaseNames(): Promise<string[]> {
  return (await indexedDB.databases()).flatMap((row) => (row.name ? [row.name] : []));
}

async function resetAll(): Promise<void> {
  localStorage.clear();
  resetOfflineDatabaseCache();
  resetMemoryOfflineDatabasesForTests();
  resetUnsavedInMemoryForTests();
  resetMemoryCollabRoomsForTests();
  for (const name of await databaseNames()) await Dexie.delete(name);
}

/** Write one row, one outbox row and one meta row of a domain through the same calls the app uses. */
async function writeDomain(domain: string): Promise<void> {
  const db = offlineDbForAccount(accountKey, domain);
  for (const name of offlineDomainTableNames(domain)) {
    const table = db.table(name);
    const path = table.schema.primKey.keyPath;
    if (typeof path !== "string" || table.schema.primKey.auto) continue;
    await table.put({ [path]: `gate-${domain}-${name}` });
  }
  await enqueueOutboxMutation(username, {
    id: `gate-${domain}`,
    domain,
    op: "create",
    payload: "{}",
  });
  await writeMeta(username, `${domain}:gate`, "1", domain);
}

describe("every registered domain has one governing app", () => {
  it("names a governing app for each registered domain", () => {
    const domains = registeredOfflineDomains();
    expect(domains.length).toBeGreaterThan(0);
    const ungoverned = domains.filter((domain) => appForOfflineDomain(domain) === null);
    expect(ungoverned).toEqual([]);
  });

  it("lists each registered domain in the per-domain wipe", () => {
    expect([...registeredOfflineDomains()].sort()).toEqual([...WIPEABLE_OFFLINE_DOMAINS].sort());
  });
});

describe("mode off keeps synced data out of IndexedDB and localStorage", () => {
  let localStorageWrites: string[];

  beforeEach(async () => {
    await resetAll();
    localStorageWrites = [];
    const original = Storage.prototype.setItem;
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (
      this: Storage,
      key: string,
      value: string,
    ) {
      localStorageWrites.push(key);
      original.call(this, key, value);
    });
    for (const app of STORAGE_APPS) setStorageMode(app, "off");
    localStorageWrites.length = 0;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    resetMemoryOfflineDatabasesForTests();
  });

  it.each([...WIPEABLE_OFFLINE_DOMAINS])(
    "writes %s rows, outbox and meta to memory only",
    async (domain) => {
      await writeDomain(domain);
      expect(await databaseNames()).toEqual([]);
      expect(localStorageWrites.filter((key) => !key.startsWith(POLICY_KEY_PREFIX))).toEqual([]);
    },
  );

  it.each([...STORAGE_APPS])("keeps %s collab rooms out of y-indexeddb", async (app) => {
    const doc = new Y.Doc();
    const persistence = openCollabPersistence(app, `gate-room-${app}`, doc);
    doc.getText("t").insert(0, "typed offline");
    await persistence.whenSynced;
    expect(await databaseNames()).toEqual([]);
    expect(localStorageWrites.filter((key) => !key.startsWith(POLICY_KEY_PREFIX))).toEqual([]);
    persistence.destroy();
  });

  it("does write durably when the same app is `full`, so the spies are not vacuous", async () => {
    setStorageMode("tasks", "full");
    await writeDomain("tasks");
    expect(await databaseNames()).toContain(`wgw-offline-${accountKey}`);
  });
});

describe("a shared profile leaves no synced data after sign-out", () => {
  beforeEach(resetAll);
  afterEach(() => resetMemoryOfflineDatabasesForTests());

  it("keeps nothing in IndexedDB or the wgw.offline. localStorage keys", async () => {
    setDeviceProfile("shared");
    for (const domain of WIPEABLE_OFFLINE_DOMAINS) await writeDomain(domain);
    const doc = new Y.Doc();
    openCollabPersistence("notes", "gate-room-notes", doc);
    doc.getText("t").insert(0, "x");
    expect(await databaseNames()).toEqual([]);
    expect(Object.keys(localStorage).filter((key) => key.startsWith("wgw.offline."))).toEqual([]);
    await wipeOfflineAccountData();
    let memoryRows = 0;
    for (const db of memoryOfflineDatabases()) {
      for (const table of db.tables) memoryRows += await table.count();
    }
    expect(memoryRows).toBe(0);
    expect([...((await listCollabRoomNames("notes")) ?? [])]).toEqual([]);
    const names = await databaseNames();
    expect(names.filter((name) => name.startsWith("wgw-offline-"))).toEqual([]);
    expect(names.filter((name) => name.includes("gate-room"))).toEqual([]);
    const leftover = Object.keys(localStorage).filter((key) => key.startsWith("wgw.offline."));
    expect(leftover).toEqual([]);
  });
});

/**
 * Modules that may open a durable store for synced data. A new entry is a decision: its
 * writes must go through `storagePolicy` (or be device configuration, not synced data).
 */
const DURABLE_STORE_ALLOWLIST = new Set([
  "/src/lib/offline/core/offline-db.ts",
  "/src/lib/offline/core/offline-wipe.ts",
  "/src/lib/offline/core/memory-indexeddb.ts",
  "/src/lib/offline/core/memory-offline-data.ts",
  "/src/lib/collab/collab-room-backend.ts",
  // Device configuration, not synced data: push scopes and the diagnostics ring.
  "/src/lib/notifications/push-scope.ts",
  "/src/lib/diagnostics/error-diagnostics-store.ts",
  // The worker's precache (#3275): files of the build only, never synced data or API answers.
  "/src/sw.ts",
]);

const sources = import.meta.glob(
  ["/src/**/*.{ts,tsx}", "!/src/**/*.test.*", "!/src/**/stories/**", "!/src/**/*.stories.*"],
  { query: "?raw", import: "default", eager: true },
) as Record<string, string>;

describe("only the gate modules open a durable store", () => {
  it("opens y-indexeddb, raw IndexedDB and Dexie databases only in allowlisted modules", () => {
    const opener =
      /new\s+IndexeddbPersistence\(|\b(?:indexedDB|idb|factory)\.open\(|caches\.open\(|new\s+Dexie\(|extends\s+Dexie\b/;
    const offenders = Object.entries(sources)
      .filter(([path, text]) => opener.test(text) && !DURABLE_STORE_ALLOWLIST.has(path))
      .map(([path]) => path);
    expect(offenders).toEqual([]);
  });

  it("keeps every allowlisted module in use", () => {
    for (const path of DURABLE_STORE_ALLOWLIST) expect(sources[path]).toBeDefined();
  });
});
