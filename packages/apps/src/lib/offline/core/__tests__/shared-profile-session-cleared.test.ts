// @vitest-environment jsdom
// A forced sign-out (expired session, server rejection) cannot ask: on a shared device it wipes
// everything, unsent work included; on an own device it keeps the local data.
import "fake-indexeddb/auto";
import Dexie from "dexie";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { offlineDbForAccount, resetOfflineDatabaseCache } from "@/lib/offline/core/offline-db";
import { onSessionCleared } from "@/lib/offline/core/offline-wipe";
import { answerDeviceProfile } from "@/lib/offline/core/device-profile-question";
import {
  setBodySyncBudget,
  setDeviceProfile,
  storagePolicy,
} from "@/lib/offline/core/storage-policy";

async function seed(username: string): Promise<string> {
  const db = offlineDbForAccount(username);
  await db.open();
  await db.meta.put({ key: "unsent", value: "x" });
  const name = db.name;
  db.close();
  resetOfflineDatabaseCache();
  return name;
}

async function exists(name: string): Promise<boolean> {
  return (await indexedDB.databases()).some((row) => row.name === name);
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 150));

describe("onSessionCleared and the device profile", () => {
  beforeEach(async () => {
    localStorage.clear();
    resetOfflineDatabaseCache();
    for (const row of await indexedDB.databases()) if (row.name) await Dexie.delete(row.name);
  });

  it.each(["refresh_expired", "retry_cap_exceeded", "401_online"])(
    "wipes the device on a shared profile when the reason is %s",
    async (reason) => {
      setDeviceProfile("shared");
      const name = await seed("alice");
      onSessionCleared(reason, true, "alice");
      await vi.waitFor(async () => expect(await exists(name)).toBe(false), { timeout: 5000 });
    },
  );

  it("keeps an own device's data when the session expires", async () => {
    setDeviceProfile("own");
    const name = await seed("alice");
    onSessionCleared("refresh_expired", true, "alice");
    onSessionCleared("retry_cap_exceeded", true, "alice");
    await settle();
    expect(await exists(name)).toBe(true);
  });

  it("leaves a user-initiated sign-out to its own confirmed path", async () => {
    setDeviceProfile("shared");
    const name = await seed("alice");
    onSessionCleared("user_initiated", false, "alice");
    await settle();
    expect(await exists(name)).toBe(true);
  });
});

describe("answering own", () => {
  it("turns automatic file saving back on, for a device migrated with it off", async () => {
    localStorage.clear();
    setBodySyncBudget("drive", { autoBodySync: false });
    await answerDeviceProfile("own");
    expect(storagePolicy("drive").budget?.autoBodySync).toBe(true);
    expect(storagePolicy("docs").budget?.autoBodySync).toBe(true);
  });
});
