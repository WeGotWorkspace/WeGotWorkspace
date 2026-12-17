// @vitest-environment jsdom
// #2841: a Project collaborator's offline copy survives a local session expiry and goes on a
// server rejection; a guest without a Project loses it either way.
import "fake-indexeddb/auto";
import Dexie from "dexie";
import { beforeEach, describe, expect, it } from "vitest";
import {
  PROJECT_COLLABORATOR_KEY,
  forgetAccountOrigin,
  rememberAccountOrigin,
  rememberProjectCollaborator,
} from "@/lib/api/wgw/external-account";
import { offlineDbForAccount, resetOfflineDatabaseCache } from "@/lib/offline/core/offline-db";
import { onSessionCleared, wipeOfflineAccountDataFor } from "@/lib/offline/core/offline-wipe";
import { PROJECTS_CACHE_KEY } from "@/lib/projects/projects-store";

async function seed(username: string): Promise<string> {
  const db = offlineDbForAccount(username);
  await db.open();
  await db.meta.put({ key: "secret", value: "x" });
  const name = db.name;
  db.close();
  resetOfflineDatabaseCache();
  return name;
}

async function exists(name: string): Promise<boolean> {
  return (await indexedDB.databases()).some((row) => row.name === name);
}

async function settle(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 100));
}

describe("onSessionCleared for an external account", () => {
  beforeEach(async () => {
    localStorage.clear();
    forgetAccountOrigin();
    resetOfflineDatabaseCache();
    for (const row of await indexedDB.databases()) if (row.name) await Dexie.delete(row.name);
  });

  it("keeps a collaborator's database on refresh_expired and the flag with it", async () => {
    const name = await seed("gst-abc");
    rememberAccountOrigin("guest");
    rememberProjectCollaborator(true);
    onSessionCleared("refresh_expired", true, "gst-abc");
    await settle();
    expect(await exists(name)).toBe(true);
    expect(localStorage.getItem(PROJECT_COLLABORATOR_KEY)).toBe("1");
  });

  it("wipes a collaborator's database on 401_online", async () => {
    const name = await seed("gst-abc");
    rememberAccountOrigin("guest");
    rememberProjectCollaborator(true);
    onSessionCleared("401_online", true, "gst-abc");
    await settle();
    expect(await exists(name)).toBe(false);
  });

  it.each(["refresh_expired", "401_online"])(
    "wipes a guest without a Project on %s",
    async (reason) => {
      const name = await seed("gst-abc");
      rememberAccountOrigin("guest");
      onSessionCleared(reason, true, "gst-abc");
      await settle();
      expect(await exists(name)).toBe(false);
    },
  );

  it("removes the owner's cached Projects list with the account wipe", async () => {
    localStorage.setItem(
      PROJECTS_CACHE_KEY,
      JSON.stringify({ username: "gst-abc", teams: [], projects: [] }),
    );
    await wipeOfflineAccountDataFor("gst-abc");
    expect(localStorage.getItem(PROJECTS_CACHE_KEY)).toBeNull();
    localStorage.setItem(
      PROJECTS_CACHE_KEY,
      JSON.stringify({ username: "ada", teams: [], projects: [] }),
    );
    await wipeOfflineAccountDataFor("gst-abc");
    expect(localStorage.getItem(PROJECTS_CACHE_KEY)).not.toBeNull();
  });
});
