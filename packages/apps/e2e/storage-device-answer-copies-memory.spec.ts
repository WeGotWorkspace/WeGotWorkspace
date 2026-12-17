// Answering "My own device" on the sign-in question keeps what was typed while it was open (#2642).
// Until the answer nothing is saved on the device, so an offline note lives in memory only; the
// answer must copy it to the device before every tab moves to the durable backend.
import { expect, test } from "./helpers/live-test";
import type { BrowserContext, Page } from "./helpers/live-test";
import { api, OWNER, passwordFor } from "./helpers/live-matrix";
import { appendToActiveNoteBody, NOTE_EDITOR, noteTokenOnServer } from "./helpers/notes-live";

const ASK = "wgw.dev.askDeviceProfile";

async function makeUser(prefix: string): Promise<string> {
  const username = `${prefix}-${Date.now().toString(36)}`;
  const { status, json } = await api(OWNER, "POST", "/admin/users", {
    username,
    password: passwordFor(username),
    displayName: username,
    email: `${username}@example.test`,
  });
  if (status >= 300) throw new Error(`create user ${status} ${JSON.stringify(json)}`);
  return username;
}

const question = (page: Page) =>
  page.getByRole("alertdialog").filter({ hasText: "Whose device is this?" });

type Network = { offline: boolean; releaseQuestion: () => void; questionLoaded: Promise<void> };

/**
 * One handler per page: the question's chunk waits until released, and "offline" aborts the API and
 * the reachability probe (the shell still loads, as with the DevTools offline shape).
 */
async function control(page: Page, network: Network): Promise<void> {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "onLine", {
      configurable: true,
      get: () => (window as unknown as { __wgwOffline?: boolean }).__wgwOffline !== true,
    });
  });
  await page.route("**/*", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.pathname.includes("device-profile-question-dialog")) {
      await network.questionLoaded;
      return route.continue();
    }
    if (
      network.offline &&
      ((request.method() === "HEAD" && url.pathname === "/") || url.pathname.includes("/api/v1/"))
    ) {
      return route.abort("failed");
    }
    return route.continue();
  });
}

/** True when `needle` is in any value of any object store of any database on this origin. */
async function storesContain(page: Page, needle: string): Promise<boolean> {
  return page.evaluate(async (text) => {
    const decoder = new TextDecoder("utf-8", { fatal: false });
    const hit = (value: unknown, depth = 0): boolean => {
      if (depth > 12 || value === null || value === undefined) return false;
      if (typeof value === "string") return value.includes(text);
      if (value instanceof ArrayBuffer) return decoder.decode(value).includes(text);
      if (ArrayBuffer.isView(value)) {
        return decoder
          .decode(new Uint8Array(value.buffer, value.byteOffset, value.byteLength))
          .includes(text);
      }
      if (typeof value === "object") return Object.values(value).some((v) => hit(v, depth + 1));
      return false;
    };
    for (const info of await indexedDB.databases()) {
      if (!info.name) continue;
      const db = await new Promise<IDBDatabase | null>((resolve) => {
        const request = indexedDB.open(info.name as string);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => resolve(null);
        request.onblocked = () => resolve(null);
      });
      if (!db) continue;
      try {
        for (const name of Array.from(db.objectStoreNames)) {
          const rows = await new Promise<unknown[]>((resolve) => {
            const request = db.transaction(name, "readonly").objectStore(name).getAll();
            request.onsuccess = () => resolve(request.result);
            request.onerror = () => resolve([]);
          });
          if (rows.some((row) => hit(row))) return true;
        }
      } finally {
        db.close();
      }
    }
    return false;
  }, needle);
}

test.describe("Own-device answer keeps memory edits (live app)", () => {
  test.describe.configure({ timeout: 240_000 });

  test("an offline edit made while the question is open survives answering own from a second tab", async ({
    browser,
  }) => {
    const username = await makeUser("e2e-dcm");
    const stamp = Date.now().toString(36);
    const sentence = `e2e-memory-${stamp}`;
    const offlineSentence = `e2e-offline-${stamp}`;
    const context: BrowserContext = await browser.newContext({
      storageState: { cookies: [], origins: [] },
    });
    await context.addInitScript((key) => localStorage.setItem(key, "1"), ASK);
    let release: () => void = () => undefined;
    const network: Network = {
      offline: false,
      releaseQuestion: () => release(),
      questionLoaded: new Promise<void>((resolve) => {
        release = resolve;
      }),
    };
    const tabA = await context.newPage();
    try {
      await control(tabA, network);
      await tabA.goto("/login");
      await tabA.getByLabel("Username").fill(username);
      await tabA.locator("#password").fill(passwordFor(username));
      await tabA.getByRole("button", { name: "Sign in" }).click();
      await expect(tabA.locator("#password")).toHaveCount(0, { timeout: 30_000 });
      await tabA.goto("/notes");
      await expect(tabA.getByRole("button", { name: "New note" })).toBeVisible({ timeout: 30_000 });
      await expect(question(tabA)).toHaveCount(0);

      await tabA.getByRole("button", { name: "New note" }).click();
      await expect(tabA.locator(NOTE_EDITOR)).toBeVisible({ timeout: 30_000 });
      await appendToActiveNoteBody(tabA, sentence);
      await expect.poll(() => noteTokenOnServer(tabA, sentence), { timeout: 60_000 }).toBe(true);

      // Tab B opens the same note while the question is still unanswered.
      const tabB = await context.newPage();
      await control(tabB, network);
      await tabB.goto("/notes");
      await tabB.locator(".list-item__button").filter({ hasText: sentence }).first().click();
      await expect(tabB.locator(NOTE_EDITOR)).toContainText(sentence, { timeout: 30_000 });

      // Offline in tab A: this sentence never reaches the server, and the device keeps nothing yet.
      network.offline = true;
      await appendToActiveNoteBody(tabA, offlineSentence);
      await expect(tabA.locator(NOTE_EDITOR)).toContainText(offlineSentence);
      await tabA.waitForTimeout(3_000);
      expect(await storesContain(tabA, offlineSentence)).toBe(false);

      network.releaseQuestion();
      await expect(question(tabB)).toBeVisible({ timeout: 30_000 });
      await tabB.getByRole("button", { name: "My own device" }).click();
      await expect(question(tabB)).toHaveCount(0, { timeout: 30_000 });
      await expect
        .poll(() => tabB.evaluate(() => localStorage.getItem("wgw.device.storagePolicy")), {
          timeout: 30_000,
        })
        .toContain('"own"');

      // Offline reload of tab A: both sentences come from the device, not from memory.
      await tabA.reload();
      await tabA.locator(".list-item__button").filter({ hasText: sentence }).first().click();
      await expect(tabA.locator(NOTE_EDITOR)).toContainText(offlineSentence, { timeout: 30_000 });
      await expect(tabA.locator(NOTE_EDITOR)).toContainText(sentence);

      network.offline = false;
      await expect
        .poll(() => noteTokenOnServer(tabA, offlineSentence), { timeout: 60_000 })
        .toBe(true);
    } finally {
      await context.close();
    }
  });
});
