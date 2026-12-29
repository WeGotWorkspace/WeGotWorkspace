// @vitest-environment jsdom
// Epic #2840 chunk F: an external account (an invited guest, `origin = guest` from `GET /me`)
// keeps no offline copy on the device, and loses whatever is there when its access goes.
import "fake-indexeddb/auto";
import Dexie from "dexie";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import {
  ACCOUNT_ORIGIN_KEY,
  isExternalAccount,
  forgetAccountOrigin,
  isAccountOriginPending,
  noteAccountOriginLookupFailed,
  settleAccountOrigin,
  rememberAccountOrigin,
} from "@/lib/api/wgw/external-account";
import {
  clearWgwSession,
  resetWgwSessionStateForTests,
  wgwFetchPrincipal,
} from "@/lib/api/wgw/http";
import { openCollabRoomPersistence } from "@/lib/collab/collab-room-persistence";
import { wipeExternalAccountCopies } from "@/lib/offline/core/external-account-wipe";
import {
  rememberOfflineUsername,
  resolveOfflineUsername,
} from "@/lib/offline/core/offline-account";
import { offlineDbForAccount, resetOfflineDatabaseCache } from "@/lib/offline/core/offline-db";

const originalFetch = globalThis.fetch;

async function indexedDbNames(): Promise<string[]> {
  const rows = await indexedDB.databases();
  return rows.flatMap((row) => (row.name ? [row.name] : []));
}

async function seedAccountDatabase(username: string): Promise<string> {
  const db = offlineDbForAccount(username);
  await db.open();
  await db.meta.put({ key: "secret", value: `${username}-private` });
  const name = db.name;
  db.close();
  resetOfflineDatabaseCache();
  return name;
}

function base64url(value: string): string {
  return btoa(value).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function installMemberSession(): void {
  const exp = Math.floor(Date.now() / 1_000) + 3_600;
  const token = `${base64url(JSON.stringify({ alg: "HS256" }))}.${base64url(JSON.stringify({ exp, sub: "gst-abc" }))}.sig`;
  localStorage.setItem("wgw.api.access_token", token);
  localStorage.setItem("wgw.api.session_kind", "member");
  localStorage.setItem("wgw.api.access_expires_at", String(Date.now() + 3_600_000));
  localStorage.setItem("wgw.api.refresh_expires_at", String(Date.now() + 86_400_000));
}

describe("external account keeps no offline copy", () => {
  beforeEach(async () => {
    localStorage.clear();
    forgetAccountOrigin();
    resetWgwSessionStateForTests();
    resetOfflineDatabaseCache();
    for (const name of await indexedDbNames()) await Dexie.delete(name);
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it("knows the account is external from its origin, not its username", () => {
    rememberAccountOrigin("local");
    expect(isExternalAccount()).toBe(false);
    rememberAccountOrigin("federated");
    expect(isExternalAccount()).toBe(false);
    rememberAccountOrigin("guest");
    expect(isExternalAccount()).toBe(true);
    rememberAccountOrigin(null);
    expect(localStorage.getItem(ACCOUNT_ORIGIN_KEY)).toBeNull();
    expect(isExternalAccount()).toBe(false);
  });

  it("records the origin from UserSettings", async () => {
    installMemberSession();
    const settings = {
      id: "singleton",
      username: "gst-abc",
      origin: "guest",
      groups: [],
      isAdmin: false,
      mfa: { enabled: false },
    };
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      const body = url.endsWith("/jmap")
        ? { methodResponses: [["UserSettings/get", { state: "s1", list: [settings] }, "get"]] }
        : {};
      return new Response(JSON.stringify(body), { status: 200 });
    }) as typeof fetch;

    await wgwFetchPrincipal();

    expect(isExternalAccount()).toBe(true);
  });

  it("gives an external account no offline username, whatever the session says", () => {
    rememberAccountOrigin("guest");
    rememberOfflineUsername("docs", "gst-abc");

    expect(localStorage.getItem("wgw.offline.docs.username")).toBeNull();
    expect(resolveOfflineUsername("docs", "gst-abc")).toBeNull();
  });

  it("still gives a local account its offline username", () => {
    rememberAccountOrigin("local");
    rememberOfflineUsername("docs", "alice");

    expect(resolveOfflineUsername("docs", undefined)).toBe("alice");
    expect(resolveOfflineUsername("docs", "alice")).toBe("alice");
  });

  it("keeps an external account's collab room in memory", async () => {
    rememberAccountOrigin("guest");
    const ydoc = new Y.Doc();
    const persistence = openCollabRoomPersistence("room-for-guest", ydoc);
    await persistence.whenSynced;
    await persistence.set("pending", 1);

    expect(await persistence.get("pending")).toBe(1);
    expect(await indexedDbNames()).not.toContain("room-for-guest");
    await persistence.destroy();
    ydoc.destroy();
  });

  it("holds the origin as pending until /me answers or fails, online with a session only", async () => {
    expect(isAccountOriginPending()).toBe(false);
    installMemberSession();
    expect(isAccountOriginPending()).toBe(true);

    // Offline, a missing origin means a local account: an offline member keeps their copy.
    const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    expect(isAccountOriginPending()).toBe(false);
    online.mockRestore();

    await settleAccountOrigin(Promise.resolve({ ok: true, json: { origin: "guest" } }));
    expect(isAccountOriginPending()).toBe(false);
    expect(isExternalAccount()).toBe(true);
  });

  it("settles a failed /me as a local account", async () => {
    installMemberSession();
    await settleAccountOrigin(Promise.resolve({ ok: false }));
    expect(isAccountOriginPending()).toBe(false);
    expect(isExternalAccount()).toBe(false);
    await expect(settleAccountOrigin(Promise.reject(new Error("offline")))).rejects.toThrow();
    noteAccountOriginLookupFailed();
  });

  it("still stores a local account's collab room", async () => {
    rememberAccountOrigin("local");
    const ydoc = new Y.Doc();
    const persistence = openCollabRoomPersistence("room-for-member", ydoc);
    await persistence.whenSynced;

    expect(await indexedDbNames()).toContain("room-for-member");
    await persistence.destroy();
    ydoc.destroy();
  });

  it("on access loss wipes only the external account's own copies", async () => {
    installMemberSession();
    rememberAccountOrigin("local");
    const memberDb = await seedAccountDatabase("alice");
    const guestDb = await seedAccountDatabase("gst-abc");
    localStorage.setItem("wgw.offline.docs.username", "gst-abc");
    localStorage.setItem("wgw.offline.notes.username", "alice");
    await wipeExternalAccountCopies();
    expect(await indexedDbNames()).toContain(guestDb);

    rememberAccountOrigin("guest");
    await wipeExternalAccountCopies();
    const left = await indexedDbNames();
    expect(left).not.toContain(guestDb);
    // Another account's copy on this browser is not the guest's to delete.
    expect(left).toContain(memberDb);
    expect(localStorage.getItem("wgw.offline.docs.username")).toBeNull();
    expect(localStorage.getItem("wgw.offline.notes.username")).toBe("alice");
  });

  it("wipes the guest's copies and forgets the origin when its session is cleared", async () => {
    installMemberSession();
    rememberAccountOrigin("guest");
    const leftover = await seedAccountDatabase("gst-abc");
    const memberDb = await seedAccountDatabase("alice");

    clearWgwSession("401_online");

    expect(isExternalAccount()).toBe(false);
    await vi.waitFor(async () => expect(await indexedDbNames()).not.toContain(leftover));
    expect(await indexedDbNames()).toContain(memberDb);
  });

  it("leaves a local account's copy when its session is cleared", async () => {
    installMemberSession();
    rememberAccountOrigin("local");
    const kept = await seedAccountDatabase("alice");

    clearWgwSession("401_online");
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(await indexedDbNames()).toContain(kept);
  });
});
