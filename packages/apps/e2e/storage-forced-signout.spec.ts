// Forced sign-out (#2642): an expired session on a shared device wipes the device without asking,
// unsent work in other tabs included; on an own device the durable offline rows survive.
import { expect, test } from "./helpers/live-test";
import type { Browser, BrowserContext, Page } from "./helpers/live-test";
import {
  E2E_PASSWORD,
  E2E_USERNAME,
  NOTE_EDITOR,
  appendToActiveNoteBody,
  blockReachabilityAndApi,
  expectPendingDotVisible,
  noteTokenOnServer,
  openSeededNote,
  seedNoteWithToken,
  restoreNetwork,
  waitForNotesListReady,
} from "./helpers/notes-live";

const API = process.env.WGW_E2E_API_URL ?? "http://127.0.0.1:9080";

type Profile = "shared" | "own";

/** Offline account databases and how many of their `notes_notes` rows hold the token. */
async function deviceTraces(page: Page, token: string) {
  return page.evaluate(async (needle) => {
    const names = (await indexedDB.databases()).flatMap((row) => (row.name ? [row.name] : []));
    const offlineDatabases = names.filter((name) => name.startsWith("wgw-offline-"));
    const roomDatabases = names.filter((name) => !name.startsWith("wgw-"));
    let noteRows = 0;
    for (const name of offlineDatabases) {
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
    return { offlineDatabases, roomDatabases, noteRows };
  }, token);
}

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

async function signedInContext(browser: Browser, profile: Profile): Promise<BrowserContext> {
  const context = await browser.newContext({ storageState: { cookies: [], origins: [] } });
  await context.addInitScript(
    (policy) => {
      // Only seed once: a later reload must keep what the app wrote.
      if (localStorage.getItem("wgw.device.storagePolicy") === null)
        localStorage.setItem("wgw.device.storagePolicy", JSON.stringify(policy));
    },
    { version: 1, profile, modes: {}, budgets: {} },
  );
  const page = await context.newPage();
  await page.goto("/login");
  await page.getByLabel("Username").fill(E2E_USERNAME);
  await page.locator("#password").fill(E2E_PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.locator("#password")).toHaveCount(0, { timeout: 30_000 });
  await page.close();
  return context;
}

async function openNotes(context: BrowserContext): Promise<Page> {
  const tab = await context.newPage();
  await tab.goto("/notes");
  await expect(tab.getByRole("button", { name: "New note" })).toBeVisible({ timeout: 30_000 });
  await waitForNotesListReady(tab);
  return tab;
}

async function newNoteWithToken(tab: Page, token: string): Promise<void> {
  await tab.getByRole("button", { name: "New note" }).click();
  await expect(tab.locator(NOTE_EDITOR)).toBeVisible({ timeout: 20_000 });
  await appendToActiveNoteBody(tab, token);
  await expect(tab.locator(NOTE_EDITOR)).toContainText(token);
}

/** Both expiry keys in the past: the next online `wgwEnsureSession` clears with `refresh_expired`. */
async function expireSession(tab: Page): Promise<void> {
  await tab.evaluate(() => {
    const past = String(Date.now() - 60_000);
    localStorage.setItem("wgw.api.access_expires_at", past);
    localStorage.setItem("wgw.api.refresh_expires_at", past);
  });
}

async function signInAgain(tab: Page): Promise<void> {
  await tab.getByLabel("Username").fill(E2E_USERNAME);
  await tab.locator("#password").fill(E2E_PASSWORD);
  await tab.getByRole("button", { name: "Sign in" }).click();
  await expect(tab.locator("#password")).toHaveCount(0, { timeout: 30_000 });
}

test.describe("Forced sign-out and the device profile (live app)", () => {
  test.describe.configure({ timeout: 240_000 });

  test("shared device: an expired session in tab B wipes tab A's unsent edit without asking", async ({
    browser,
  }) => {
    const token = `e2e-forced-shared-${Date.now()}`;
    const context = await signedInContext(browser, "shared");
    try {
      const tabA = await openNotes(context);
      const tabB = await openNotes(context);

      const before = await deviceTraces(tabA, token);
      expect(before.offlineDatabases.length).toBeGreaterThan(0);

      await blockReachabilityAndApi(tabA);
      await newNoteWithToken(tabA, token);
      expect((await deviceTraces(tabA, token)).noteRows).toBe(0);

      await expireSession(tabB);
      await tabB.reload();
      await expect(tabB.locator("#password")).toBeVisible({ timeout: 30_000 });

      await expect
        .poll(async () => (await deviceTraces(tabB, token)).offlineDatabases, { timeout: 15_000 })
        .toEqual([]);
      expect((await deviceTraces(tabB, token)).noteRows).toBe(0);

      await signInAgain(tabB);
      await tabB.goto("/notes");
      await expect(tabB.getByRole("button", { name: "New note" })).toBeVisible({ timeout: 30_000 });
      await waitForNotesListReady(tabB);
      expect((await deviceTraces(tabB, token)).roomDatabases).toEqual(before.roomDatabases);

      // Tab A still holds the editor: with the network back, a surviving edit would upload now.
      await restoreNetwork(tabA);
      await tabA.waitForTimeout(15_000);
      expect(await serverHasToken(token)).toBe(false);

      await tabA.reload();
      await waitForNotesListReady(tabA);
      await expect(tabA.locator("body")).not.toContainText(token);
      expect((await deviceTraces(tabA, token)).noteRows).toBe(0);
    } finally {
      await context.close();
    }
  });

  test("own device: an expired session keeps the durable row and it syncs after signing in again", async ({
    browser,
  }) => {
    const stamp = Date.now();
    const base = `e2e-forced-own-base-${stamp}`;
    const token = `e2e-forced-own-${stamp}`;
    const context = await signedInContext(browser, "own");
    try {
      const tab = await openNotes(context);
      await seedNoteWithToken(tab, base);
      await openSeededNote(tab, base);
      await blockReachabilityAndApi(tab);
      await appendToActiveNoteBody(tab, token);
      await expectPendingDotVisible(tab);
      await expect
        .poll(async () => (await deviceTraces(tab, token)).noteRows, { timeout: 30_000 })
        .toBeGreaterThan(0);

      // Expire while the API is still blocked, so the append cannot sync before the sign-out.
      await expireSession(tab);
      expect(await serverHasToken(token)).toBe(false);
      await restoreNetwork(tab);
      await tab.reload();
      await expect(tab.locator("#password")).toBeVisible({ timeout: 30_000 });

      expect((await deviceTraces(tab, token)).noteRows).toBeGreaterThan(0);

      await signInAgain(tab);
      await tab.goto("/notes");
      await waitForNotesListReady(tab);
      // The unsent body lives in the note's collab buffer; opening the note flushes it.
      await tab.locator(".list-item__button").filter({ hasText: token }).first().click();
      await expect(tab.locator(NOTE_EDITOR)).toBeVisible({ timeout: 20_000 });
      await expect.poll(() => noteTokenOnServer(tab, token), { timeout: 60_000 }).toBe(true);
    } finally {
      await context.close();
    }
  });
});
