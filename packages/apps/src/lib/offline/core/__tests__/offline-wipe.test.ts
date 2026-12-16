// @vitest-environment jsdom
import "fake-indexeddb/auto";
import Dexie from "dexie";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { IndexeddbPersistence } from "y-indexeddb";
import * as Y from "yjs";
import { rememberOfflineUsername } from "@/lib/offline/core/offline-account";
import { offlineDbForAccount, resetOfflineDatabaseCache } from "@/lib/offline/core/offline-db";
import {
  countDiscardedQueuedUploads,
  countDiscardedUnsyncedChanges,
  wipeOfflineAccountData,
} from "@/lib/offline/core/offline-wipe";
import {
  WIPEABLE_OFFLINE_DOMAINS,
  countDomainWipe,
  wipeOfflineDomain,
} from "@/lib/offline/core/offline-wipe-domain";
import { appForOfflineDomain } from "@/lib/offline/core/storage-policy";
import { PENDING_SERVER_SAVE_KEY } from "@/lib/collab/pending-server-save-key";

const LEGACY_KEY = "wgw.offline.deviceContentSettings";
const POLICY_KEY = "wgw.device.storagePolicy";

async function seedPendingServerSave(name: string): Promise<void> {
  const ydoc = new Y.Doc();
  const persistence = new IndexeddbPersistence(name, ydoc);
  await persistence.whenSynced;
  await persistence.set(PENDING_SERVER_SAVE_KEY, 1);
  await persistence.destroy();
  ydoc.destroy();
}

async function names(): Promise<string[]> {
  return (await indexedDB.databases()).flatMap((row) => (row.name ? [row.name] : []));
}

async function outboxIds(db: ReturnType<typeof offlineDbForAccount>): Promise<string[]> {
  return (await db.outbox.toArray()).map((row) => row.id).sort();
}

/** One account with rows, outbox entries and unsaved bodies in several domains. */
async function seedAccount() {
  rememberOfflineUsername("drive", "alice");
  // Registrations come from the wipe's own imports; load them before the first open.
  await Promise.all(WIPEABLE_OFFLINE_DOMAINS.map((domain) => countDomainWipe(domain)));
  resetOfflineDatabaseCache();
  const db = offlineDbForAccount("alice");
  await db.open();
  for (const [id, domain] of [
    ["o-notes-1", "notes"],
    ["o-notes-2", "notes"],
    ["o-tasks-1", "tasks"],
    ["o-drive-1", "drive"],
    ["o-docs-1", "docs"],
  ] as const) {
    await db.outbox.put({ id, domain, op: "x", payload: "{}", createdAt: 1, retries: 0 });
  }
  await db.table("notes_notes").put({ id: "note-1" });
  await db.table("tasks_items").put({ id: "task-1" });
  await db.table("docs_availability").put({ id: "Docs/a.md", nodeId: "doc-node" });
  await db.table("drive_entries").bulkPut([
    { id: "Drive/f.bin", nodeId: "file-node" },
    { id: "Drive/queued.bin", nodeId: "q-node", uploadId: "u1" },
    { id: "Docs/a.md", nodeId: "doc-node" },
  ]);
  const upload = {
    batchId: "b1",
    name: "a.txt",
    status: "queued",
    size: 1,
    mimeType: "text/plain",
    bytesDone: 0,
    createdAt: 1,
    localCopy: true,
    transientFailures: 0,
  };
  await db.table("drive_upload_items").bulkPut([
    { ...upload, id: "u1" },
    { ...upload, id: "u2" },
  ]);
  await db.meta.bulkPut([
    { key: "notes:session", value: "n" },
    { key: "tasks:changes-state", value: "t" },
    { key: "drive:bootstrap", value: "d" },
    { key: "parked-writes:notes", value: "p" },
  ]);
  await seedPendingServerSave("note-1:v2");
  await seedPendingServerSave("doc-node:v3");
  await seedPendingServerSave("file-node:v3");
  return db;
}

beforeEach(() => {
  window.localStorage.clear();
});

afterEach(async () => {
  resetOfflineDatabaseCache();
  for (const name of await names()) await Dexie.delete(name);
});

describe("per-domain wipe", () => {
  it("names the governing app for every wipeable domain", () => {
    for (const domain of WIPEABLE_OFFLINE_DOMAINS) {
      expect(appForOfflineDomain(domain)).not.toBeNull();
    }
    expect(appForOfflineDomain("versions")).toBe("docs");
  });

  it("rejects an unknown domain", async () => {
    await expect(countDomainWipe("nope")).rejects.toThrow(/Unknown offline domain/);
    await expect(wipeOfflineDomain("nope")).rejects.toThrow(/Unknown offline domain/);
  });

  it("counts only the rows that domain's wipe deletes", async () => {
    await seedAccount();
    await expect(countDomainWipe("notes")).resolves.toEqual({
      outboxRows: 2,
      pendingCollabBodies: 1,
      queuedUploads: 0,
      total: 3,
    });
    await expect(countDomainWipe("tasks")).resolves.toMatchObject({ outboxRows: 1, total: 1 });
    await expect(countDomainWipe("docs")).resolves.toMatchObject({
      outboxRows: 1,
      pendingCollabBodies: 1,
    });
    await expect(countDomainWipe("contacts")).resolves.toMatchObject({ total: 0 });
    // The logout total is device-wide and stays that way.
    await expect(countDiscardedUnsyncedChanges()).resolves.toBe(2 + 1 + 1 + 1 + 3);
  });

  it("counts Drive queued uploads with its outbox and its own collab rooms", async () => {
    await seedAccount();
    await expect(countDomainWipe("drive")).resolves.toEqual({
      outboxRows: 1,
      // `doc-node` belongs to Docs, so only `file-node` counts here.
      pendingCollabBodies: 1,
      queuedUploads: 2,
      total: 4,
    });
    await expect(countDiscardedQueuedUploads()).resolves.toBe(2);
  });

  it("wipes one domain and leaves the others", async () => {
    await seedAccount();
    await wipeOfflineDomain("notes");
    const db = offlineDbForAccount("alice");
    expect(await db.table("notes_notes").count()).toBe(0);
    expect(await outboxIds(db)).toEqual(["o-docs-1", "o-drive-1", "o-tasks-1"]);
    expect((await db.meta.toArray()).map((row) => row.key).sort()).toEqual([
      "drive:bootstrap",
      "tasks:changes-state",
      "wipe-resync:notes",
    ]);
    expect(await db.table("tasks_items").count()).toBe(1);
    expect(await db.table("docs_availability").count()).toBe(1);
    expect(await db.table("drive_entries").count()).toBe(3);
    const left = await names();
    expect(left).not.toContain("note-1:v2");
    expect(left).toContain("doc-node:v3");
    expect(left).toContain("file-node:v3");
    // What the count said is gone.
    await expect(countDomainWipe("notes")).resolves.toMatchObject({ total: 0 });
  });

  it("keeps the Drive upload queue unless the caller says its count was shown", async () => {
    await seedAccount();
    await wipeOfflineDomain("drive");
    let db = offlineDbForAccount("alice");
    expect(await db.table("drive_upload_items").count()).toBe(2);
    // Only the entries without a queued upload go; the placeholder stays with its upload.
    expect((await db.table("drive_entries").toArray()).map((row) => row.id)).toEqual([
      "Drive/queued.bin",
    ]);
    expect(await outboxIds(db)).not.toContain("o-drive-1");
    expect(await names()).not.toContain("file-node:v3");
    expect(await names()).toContain("doc-node:v3");

    await wipeOfflineDomain("drive", { discardQueuedUploads: true });
    db = offlineDbForAccount("alice");
    expect(await db.table("drive_upload_items").count()).toBe(0);
    expect(await db.table("drive_entries").count()).toBe(0);
    await expect(countDomainWipe("drive")).resolves.toMatchObject({ total: 0 });
  });

  it("wipes Docs and its pinned document rooms without touching Drive entries", async () => {
    await seedAccount();
    await wipeOfflineDomain("docs");
    const db = offlineDbForAccount("alice");
    expect(await db.table("docs_availability").count()).toBe(0);
    expect(await names()).not.toContain("doc-node:v3");
    expect(await names()).toContain("file-node:v3");
    expect(await db.table("drive_entries").count()).toBe(3);
  });
});

describe("per-domain wipe edge cases", () => {
  it("deletes a claimed parked write with the domain's parked writes", async () => {
    const db = await seedAccount();
    await db.meta.bulkPut([
      { key: "parked-writes-claims:notes", value: "claimed" },
      { key: "parked-writes-claims:tasks", value: "other" },
    ]);
    await wipeOfflineDomain("notes");
    const keys = (await offlineDbForAccount("alice").meta.toArray()).map((row) => row.key);
    expect(keys).not.toContain("parked-writes-claims:notes");
    expect(keys).toContain("parked-writes-claims:tasks");
  });

  it("gives a Docs path with no nodeId to Docs, with the Drive row's FileNode room", async () => {
    const db = await seedAccount();
    await db.table("docs_availability").put({ id: "Docs/a.md" });
    await seedPendingServerSave("Docs/a.md:v2");
    await wipeOfflineDomain("docs");
    expect(await names()).not.toContain("Docs/a.md:v2");
    expect(await names()).not.toContain("doc-node:v3");
  });

  it("keeps a Docs path's rooms out of the Drive wipe", async () => {
    const db = await seedAccount();
    await db.table("docs_availability").put({ id: "Docs/a.md" });
    await seedPendingServerSave("Docs/a.md:v2");
    await wipeOfflineDomain("drive");
    expect(await names()).toContain("Docs/a.md:v2");
    expect(await names()).toContain("doc-node:v3");
  });

  it("gives Drive a file with no FileNode id, stored under its path", async () => {
    const db = await seedAccount();
    await db.table("drive_entries").put({ id: "Drive/plain.txt" });
    await seedPendingServerSave("Drive/plain.txt:v2");
    await expect(countDomainWipe("drive")).resolves.toMatchObject({ pendingCollabBodies: 2 });
    await wipeOfflineDomain("drive");
    expect(await names()).not.toContain("Drive/plain.txt:v2");
  });

  it("fails the wipe when an open connection blocks a room", async () => {
    await seedAccount();
    // A plain connection ignores `versionchange`, so the delete stays blocked.
    const connection = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open("note-1:v2");
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    await expect(wipeOfflineDomain("notes")).rejects.toThrow(/blocked/);
    connection.close();
    // The tables are empty now, so only the saved room names lead the next wipe to the room.
    await wipeOfflineDomain("notes");
    expect(await names()).not.toContain("note-1:v2");
    const keys = (await offlineDbForAccount("alice").meta.toArray()).map((row) => row.key);
    expect(keys).not.toContain("wipe-rooms:notes");
  });
});

describe("logout wipe from the same parts", () => {
  it("still wipes everything and keeps the policy keys", async () => {
    await seedAccount();
    window.localStorage.setItem(POLICY_KEY, '{"version":1}');
    window.localStorage.setItem(LEGACY_KEY, "{}");
    await wipeOfflineAccountData();
    const left = await names();
    expect(left.filter((name) => name.startsWith("wgw-offline-"))).toEqual([]);
    expect(left).not.toContain("note-1:v2");
    expect(left).not.toContain("doc-node:v3");
    expect(left).not.toContain("file-node:v3");
    expect(window.localStorage.getItem(POLICY_KEY)).not.toBeNull();
    expect(window.localStorage.getItem(LEGACY_KEY)).not.toBeNull();
  });
});
