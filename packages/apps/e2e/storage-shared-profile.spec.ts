// Shared device profile (#2642): nothing of an account stays on the device. Offline work lives in
// memory only, a second tab sees it at sign-out, and signing out clears it after one confirmation.
import { isKeptOnSharedDevice } from "../src/lib/offline/core/shared-device-local-storage";
import { docsUrlForFile, seedDocAtPath } from "./helpers/docs-live";
import { expect, test } from "./helpers/live-test";
import type { Browser, BrowserContext, Page } from "./helpers/live-test";
import {
  E2E_PASSWORD,
  E2E_USERNAME,
  expectPendingDotHidden,
  expectPendingDotVisible,
  NOTE_EDITOR,
  appendToActiveNoteBody,
  blockReachabilityAndApi,
  openSeededNote,
  restoreNetwork,
  seedNoteWithToken,
  waitForNotesListReady,
} from "./helpers/notes-live";

const API = process.env.WGW_E2E_API_URL ?? "http://127.0.0.1:9080";

const POLICY = { version: 1, profile: "shared", modes: {}, budgets: {} };

/** IndexedDB database names that hold Notes: the account database rows or a collab room. */
async function durableNoteTraces(page: import("@playwright/test").Page, token: string) {
  return page.evaluate(async (needle) => {
    const names = (await indexedDB.databases()).flatMap((row) => (row.name ? [row.name] : []));
    const collabDatabases = names.filter((name) => !name.startsWith("wgw-"));
    let noteRows = 0;
    for (const name of names.filter((n) => n.startsWith("wgw-offline-"))) {
      noteRows += await new Promise<number>((resolve) => {
        const open = indexedDB.open(name);
        open.onerror = () => resolve(0);
        open.onsuccess = () => {
          const db = open.result;
          if (!db.objectStoreNames.contains("notes_notes")) {
            db.close();
            return resolve(0);
          }
          const request = db.transaction("notes_notes").objectStore("notes_notes").getAll();
          request.onerror = () => {
            db.close();
            resolve(0);
          };
          request.onsuccess = () => {
            const rows = request.result as unknown[];
            db.close();
            resolve(rows.filter((row) => JSON.stringify(row).includes(needle)).length);
          };
        };
      });
    }
    return { noteRows, collabDatabases };
  }, token);
}

test.describe("Shared device profile (live app)", () => {
  test.describe.configure({ timeout: 240_000 });

  test("unsent work stays in memory, sign-out asks once with the count and then clears it", async ({
    browser,
  }) => {
    const token = `e2e-shared-${Date.now()}`;
    const context = await browser.newContext({ storageState: "e2e/.auth/admin.json" });
    await context.addInitScript((policy) => {
      localStorage.setItem("wgw.device.storagePolicy", JSON.stringify(policy));
    }, POLICY);
    const tabA = await context.newPage();

    try {
      await tabA.goto("/notes");
      await expect(tabA.getByRole("button", { name: "New note" })).toBeVisible({ timeout: 30_000 });
      await waitForNotesListReady(tabA);
      // Only this tab loses the server, so the second tab can still count and sign out.
      await blockReachabilityAndApi(tabA);
      const before = await durableNoteTraces(tabA, token);

      await tabA.getByRole("button", { name: "New note" }).click();
      await expect(tabA.locator(NOTE_EDITOR)).toBeVisible({ timeout: 20_000 });
      await appendToActiveNoteBody(tabA, token);
      await expect(tabA.locator(NOTE_EDITOR)).toContainText(token);

      const during = await durableNoteTraces(tabA, token);
      expect(during.noteRows).toBe(0);
      expect(during.collabDatabases).toEqual(before.collabDatabases);

      // A second tab signs out: it must count what the first tab has not sent yet.
      const tabB = await context.newPage();
      await tabB.goto("/logout");
      const dialog = tabB.getByRole("alertdialog").or(tabB.getByRole("dialog"));
      await expect(dialog).toContainText("Sign out and clear this shared device?", {
        timeout: 30_000,
      });
      await expect(dialog).toContainText(/This device has [1-9]\d* unsynced change/);

      await dialog.getByRole("button", { name: "Cancel" }).click();
      await expect(tabA.locator(NOTE_EDITOR)).toContainText(token);

      await tabB.goto("/logout");
      await expect(dialog).toContainText("Sign out and clear this shared device?", {
        timeout: 30_000,
      });
      await dialog.getByRole("button", { name: "Sign out" }).click();
      await expect(tabB).toHaveURL(/\/login/, { timeout: 30_000 });

      // Nothing was left on the device.
      const check = await context.newPage();
      await check.goto("/login");
      const after = await durableNoteTraces(check, token);
      expect(after.noteRows).toBe(0);
      expect(after.collabDatabases).toEqual(before.collabDatabases);
    } finally {
      await context.close();
    }
  });

  /** Own sign-in per test: the first test's sign-out revoked the stored admin session. */
  async function signedInSharedContext(browser: Browser): Promise<BrowserContext> {
    const context = await browser.newContext({ storageState: { cookies: [], origins: [] } });
    await context.addInitScript((policy) => {
      // Not again after a sign-out: the user's sign-out removes the device choice for good.
      if (localStorage.getItem("wgw.api.logged_out")) return;
      localStorage.setItem("wgw.device.storagePolicy", JSON.stringify(policy));
    }, POLICY);
    const page = await context.newPage();
    await page.goto("/login");
    await page.getByLabel("Username").fill(E2E_USERNAME);
    await page.locator("#password").fill(E2E_PASSWORD);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page.locator("#password")).toHaveCount(0, { timeout: 30_000 });
    await page.close();
    return context;
  }

  /** Sign out of a shared device: it always asks first; this answers the dialog. */
  async function confirmSharedSignOut(page: Page): Promise<void> {
    await page.goto("/logout");
    const dialog = page.getByRole("alertdialog").or(page.getByRole("dialog"));
    await expect(dialog).toContainText("Sign out and clear this shared device?", {
      timeout: 30_000,
    });
    await dialog.getByRole("button", { name: "Sign out", exact: true }).click();
  }

  /** A shared-profile context with a seeded note open in tab A, as the server has it online. */
  async function openSharedNote(context: BrowserContext, base: string): Promise<Page> {
    const tab = await context.newPage();
    await tab.goto("/notes");
    await expect(tab.getByRole("button", { name: "New note" })).toBeVisible({ timeout: 30_000 });
    await waitForNotesListReady(tab);
    await seedNoteWithToken(tab, base);
    await openSeededNote(tab, base);
    return tab;
  }

  /** The server's view, read with a fresh sign-in: the tabs' own session may be signed out. */
  async function serverHasToken(token: string): Promise<boolean> {
    const login = await fetch(`${API}/api/v1/auth/token`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: E2E_USERNAME, password: E2E_PASSWORD }),
    });
    const { access_token } = (await login.json()) as { access_token: string };
    const headers = { Authorization: `Bearer ${access_token}` };
    const read = async <T>(path: string) =>
      (await (await fetch(`${API}/api/v1${path}`, { headers })).json()) as T;
    const notebooks = (await read<{ list?: { id: string }[] }>("/notes/notebooks")).list ?? [];
    for (const { id } of notebooks) {
      const items = await read<{ list?: { title?: string; body?: string }[] }>(
        `/notes/items?notebookId=${encodeURIComponent(id)}`,
      );
      if ((items.list ?? []).some((n) => `${n.title ?? ""} ${n.body ?? ""}`.includes(token)))
        return true;
    }
    return false;
  }

  test("cancelled sign-out keeps the offline edit and syncs it; a confirmed one never uploads it", async ({
    browser,
  }) => {
    const stamp = Date.now();
    const base = `e2e-shared-base-${stamp}`;
    const tokenA = `e2e-shared-a-${stamp}`;
    const tokenB = `e2e-shared-b-${stamp}`;
    const context = await signedInSharedContext(browser);
    try {
      const tabA = await openSharedNote(context, base);
      await blockReachabilityAndApi(tabA);
      await appendToActiveNoteBody(tabA, tokenA);
      // The failed save marks the edit unsent once the save delay passed; only then is it counted.
      await expectPendingDotVisible(tabA);

      const tabB = await context.newPage();
      await tabB.goto("/logout");
      const dialog = tabB.getByRole("alertdialog").or(tabB.getByRole("dialog"));
      await expect(dialog).toContainText(/This device has [1-9]\d* unsynced change/, {
        timeout: 30_000,
      });
      await dialog.getByRole("button", { name: "Cancel" }).click();

      await restoreNetwork(tabA);
      await expect.poll(() => serverHasToken(tokenA), { timeout: 60_000 }).toBe(true);
      await expectPendingDotHidden(tabA);

      await blockReachabilityAndApi(tabA);
      await appendToActiveNoteBody(tabA, tokenB);
      await expectPendingDotVisible(tabA);
      await tabB.goto("/logout");
      await expect(dialog).toContainText(/This device has [1-9]\d* unsynced change/, {
        timeout: 30_000,
      });
      await dialog.getByRole("button", { name: "Sign out" }).click();
      await expect(tabB).toHaveURL(/\/login/, { timeout: 30_000 });

      // Tab A stays on the editor and gets its network back: the discarded edit must not upload.
      await restoreNetwork(tabA);
      await tabA.waitForTimeout(15_000);
      expect(await serverHasToken(tokenB)).toBe(false);

      await tabA.reload();
      await expect(tabA.locator("body")).not.toContainText(tokenB);
    } finally {
      await context.close();
    }
  });

  test("a typed offline edit does not survive a reload", async ({ browser }) => {
    const stamp = Date.now();
    const base = `e2e-shared-base-${stamp}`;
    const token = `e2e-shared-reload-${stamp}`;
    const context = await signedInSharedContext(browser);
    try {
      const tab = await openSharedNote(context, base);
      await blockReachabilityAndApi(tab);
      await appendToActiveNoteBody(tab, token);
      await expect(tab.locator(NOTE_EDITOR)).toContainText(token);

      await tab.reload();
      await expect(tab.locator("body")).not.toContainText(token, { timeout: 30_000 });
    } finally {
      await context.close();
    }
  });

  test("with nothing unsent, signing out offline asks once and Cancel keeps the session", async ({
    browser,
  }) => {
    const context = await signedInSharedContext(browser);
    const tab = await context.newPage();
    try {
      await tab.goto("/notes");
      await expect(tab.getByRole("button", { name: "New note" })).toBeVisible({ timeout: 30_000 });
      await waitForNotesListReady(tab);
      await blockReachabilityAndApi(tab);

      await tab.goto("/logout");
      const dialog = tab.getByRole("alertdialog").or(tab.getByRole("dialog"));
      await expect(dialog).toContainText("Sign out and clear this shared device?", {
        timeout: 30_000,
      });
      await dialog.getByRole("button", { name: "Cancel" }).click();
      await expect(tab).not.toHaveURL(/\/login/);

      await restoreNetwork(tab);
      await tab.goto("/notes");
      await expect(tab.getByRole("button", { name: "New note" })).toBeVisible({ timeout: 30_000 });
    } finally {
      await context.close();
    }
  });

  /** Rows per IndexedDB database and the `localStorage` keys, read in the page. */
  async function leftOnDevice(page: Page) {
    return page.evaluate(async () => {
      const databases = (await indexedDB.databases()).flatMap((row) =>
        row.name ? [row.name] : [],
      );
      const rows: Record<string, number> = {};
      for (const name of databases) {
        rows[name] = await new Promise<number>((resolve) => {
          const open = indexedDB.open(name);
          open.onerror = () => resolve(-1);
          open.onsuccess = () => {
            const db = open.result;
            const stores = [...db.objectStoreNames];
            if (stores.length === 0) {
              db.close();
              resolve(0);
              return;
            }
            let total = 0;
            let pending = stores.length;
            const done = () => {
              pending -= 1;
              if (pending === 0) {
                db.close();
                resolve(total);
              }
            };
            for (const store of stores) {
              const count = db.transaction(store).objectStore(store).count();
              count.onsuccess = () => {
                total += count.result;
                done();
              };
              count.onerror = done;
            }
          };
        });
      }
      return { databases, rows, localStorageKeys: Object.keys(localStorage).sort() };
    });
  }

  /**
   * Keys outside the allowlist. Sign-out starts a fresh `wgw.api.session_debug` ring (reasons and
   * timestamps); it is accepted only while it holds no account database or room names.
   */
  async function strayKeys(page: Page, keys: string[]): Promise<string[]> {
    const ring = await page.evaluate(() => localStorage.getItem("wgw.api.session_debug") ?? "");
    expect(ring).not.toMatch(/wgw-offline|Dexie|timed out/);
    return keys.filter((key) => key !== "wgw.api.session_debug" && !isKeptOnSharedDevice(key));
  }

  test("signing out of a shared device leaves no synced data behind after using every app", async ({
    browser,
  }) => {
    const context = await signedInSharedContext(browser);
    const page = await context.newPage();
    try {
      for (const route of [
        "/notes",
        "/docs",
        "/drive",
        "/tasks",
        "/contacts",
        "/calendar",
        "/meet",
      ]) {
        await page.goto(route);
        await expect(page).toHaveURL(new RegExp(route), { timeout: 30_000 });
        await page.waitForLoadState("networkidle", { timeout: 30_000 }).catch(() => undefined);
        await page.waitForTimeout(1_500);
      }
      // Account-linked choices a person makes while using the apps.
      await page.evaluate(() => {
        for (const key of [
          "wgw.ui.docs.scroll",
          "wgw.ui.sheets.filters",
          "wgw.ui.projectFilter",
          "wgw.ui.tasks.viewPrefs",
        ]) {
          localStorage.setItem(key, JSON.stringify({ path: "/private/plans.docx" }));
        }
      });

      const push = await page.evaluate(async () => {
        const registration = await navigator.serviceWorker?.getRegistration?.();
        const subscription = await registration?.pushManager?.getSubscription?.();
        const apiCaches: string[] = [];
        for (const name of await caches.keys()) {
          const cache = await caches.open(name);
          for (const request of await cache.keys()) {
            if (new URL(request.url).pathname.startsWith("/api/")) apiCaches.push(request.url);
          }
        }
        return { subscribed: Boolean(subscription), apiCaches };
      });
      expect(push.subscribed).toBe(false);
      expect(push.apiCaches).toEqual([]);

      // Cancel keeps the session and what the apps saved; the second try signs out.
      await page.goto("/logout");
      const ask = page.getByRole("alertdialog").or(page.getByRole("dialog"));
      await expect(ask).toContainText("Sign out and clear this shared device?", {
        timeout: 30_000,
      });
      await ask.getByRole("button", { name: "Cancel" }).click();
      await expect(page).not.toHaveURL(/\/login/);
      expect(
        await page.evaluate(() => localStorage.getItem("wgw.api.access_token")),
      ).not.toBeNull();
      await confirmSharedSignOut(page);
      await expect(page).toHaveURL(/\/login/, { timeout: 30_000 });

      const left = await leftOnDevice(page);
      expect(left.databases.filter((name) => name !== "wgw-push-scope")).toEqual([]);
      expect(left.rows["wgw-push-scope"] ?? 0).toBeLessThanOrEqual(1);
      // Only allowlisted keys: a key added later without a decision fails here.
      expect(await strayKeys(page, left.localStorageKeys)).toEqual([]);
      // The sign-out the user starts removes the device choice: the next sign-in asks again.
      expect(left.localStorageKeys.filter((key) => key.startsWith("wgw.device."))).toEqual([]);
    } finally {
      await context.close();
    }
  });

  test("a tab left open during sign-out writes nothing back to localStorage", async ({
    browser,
  }) => {
    const context = await signedInSharedContext(browser);
    try {
      const tabA = await context.newPage();
      await tabA.goto("/tasks");
      await expect(tabA).toHaveURL(/\/tasks/, { timeout: 30_000 });
      // Tab B has a real document open, so the Docs scroll writer is mounted.
      const docPath = `/users/${E2E_USERNAME}/shared-signout-${Date.now()}.md`;
      await seedDocAtPath(docPath, "# E2E\n");
      const tabB = await context.newPage();
      await tabB.goto(docsUrlForFile(docPath));
      await expect(tabB.locator(".ProseMirror").first()).toBeVisible({ timeout: 60_000 });
      await tabA.waitForLoadState("networkidle", { timeout: 30_000 }).catch(() => undefined);
      await tabB.evaluate(() => window.dispatchEvent(new Event("pagehide")));
      expect(await tabB.evaluate(() => localStorage.getItem("wgw.ui.docs.scroll"))).not.toBeNull();

      await tabB.evaluate(() => {
        for (const key of [
          "wgw.ui.docs.scroll",
          "wgw.ui.projectFilter",
          "wgw.ui.tasks.viewPrefs",
          "wgw.ui.calendar.viewPrefs",
        ]) {
          localStorage.setItem(key, JSON.stringify({ path: "/private/plans.docx" }));
        }
      });

      // The server session must end: the sweep waits until the token is cleared.
      const revoked = tabA.waitForRequest(/\/auth\/revoke/, { timeout: 30_000 });
      await confirmSharedSignOut(tabA);
      await revoked;
      await expect(tabA).toHaveURL(/\/login/, { timeout: 30_000 });
      await expect
        .poll(() =>
          tabB.evaluate(() => ({
            marker: localStorage.getItem("wgw.api.logged_out"),
            scroll: localStorage.getItem("wgw.ui.docs.scroll"),
          })),
        )
        .toEqual({ marker: "1", scroll: null });

      // The leftover tab shows, hides and closes: each can write scroll memory and the like.
      await tabB.evaluate(() => {
        window.dispatchEvent(new Event("pagehide"));
        document.dispatchEvent(new Event("visibilitychange"));
      });
      await tabB.waitForTimeout(2_000);

      expect(await strayKeys(tabB, (await leftOnDevice(tabB)).localStorageKeys)).toEqual([]);
      expect(await strayKeys(tabA, (await leftOnDevice(tabA)).localStorageKeys)).toEqual([]);
      await tabB.close();
      const check = await context.newPage();
      await check.goto("/login");
      expect(await strayKeys(check, (await leftOnDevice(check)).localStorageKeys)).toEqual([]);
      expect(await check.evaluate(() => localStorage.getItem("wgw.ui.docs.scroll"))).toBeNull();
    } finally {
      await context.close();
    }
  });

  test("signing out of an own device removes the view choices and the device choice", async ({
    browser,
  }) => {
    const context = await browser.newContext({ storageState: { cookies: [], origins: [] } });
    await context.addInitScript(() => {
      if (
        !localStorage.getItem("wgw.device.storagePolicy") &&
        !localStorage.getItem("wgw.api.logged_out")
      ) {
        localStorage.setItem(
          "wgw.device.storagePolicy",
          JSON.stringify({ version: 1, profile: "own", modes: {}, budgets: {} }),
        );
      }
    });
    const page = await context.newPage();
    try {
      await page.goto("/login");
      await page.getByLabel("Username").fill(E2E_USERNAME);
      await page.locator("#password").fill(E2E_PASSWORD);
      await page.getByRole("button", { name: "Sign in" }).click();
      await expect(page.locator("#password")).toHaveCount(0, { timeout: 30_000 });
      await page.evaluate(() => localStorage.setItem("wgw.ui.tasks.viewPrefs", "{}"));
      await page.goto("/logout");
      await expect(page).toHaveURL(/\/login/, { timeout: 30_000 });
      const left = await leftOnDevice(page);
      expect(left.localStorageKeys).not.toContain("wgw.ui.tasks.viewPrefs");
      expect(left.localStorageKeys.filter((key) => key.startsWith("wgw.device."))).toEqual([]);
    } finally {
      await context.close();
    }
  });
});
