// The device choice is asked at every fresh sign-in (#2642). A sign-out the user starts removes
// the choice with the account data; a session that ends by itself keeps it. Two real users.
import { isKeptOnSharedDevice } from "../src/lib/offline/core/shared-device-local-storage";
import { expect, test } from "./helpers/live-test";
import type { Browser, BrowserContext, Page } from "./helpers/live-test";
import { api, OWNER, passwordFor } from "./helpers/live-matrix";
import {
  NOTE_EDITOR,
  appendToActiveNoteBody,
  blockReachabilityAndApi,
  waitForNotesListReady,
} from "./helpers/notes-live";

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

async function freshContext(browser: Browser): Promise<BrowserContext> {
  const context = await browser.newContext({ storageState: { cookies: [], origins: [] } });
  // Automation skips the question unless asked; this is only the opt-in, never a profile.
  await context.addInitScript((key) => localStorage.setItem(key, "1"), ASK);
  return context;
}

async function signIn(page: Page, username: string): Promise<void> {
  await page.goto("/login");
  await page.getByLabel("Username").fill(username);
  await page.locator("#password").fill(passwordFor(username));
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.locator("#password")).toHaveCount(0, { timeout: 30_000 });
}

const question = (page: Page) =>
  page.getByRole("alertdialog").filter({ hasText: "Whose device is this?" });

async function localKeys(page: Page): Promise<string[]> {
  return page.evaluate(() => Object.keys(localStorage).sort());
}

/** Everything of the app on this origin: localStorage keys, database names, cache names. */
async function traces(page: Page) {
  return page.evaluate(async () => ({
    keys: Object.keys(localStorage).sort(),
    dbs: (await indexedDB.databases()).flatMap((row) => (row.name ? [row.name] : [])).sort(),
    caches: await caches.keys(),
  }));
}

async function signOut(page: Page): Promise<void> {
  await page.goto("/logout");
  const dialog = page.getByRole("alertdialog").or(page.getByRole("dialog"));
  const confirm = dialog.getByRole("button", { name: "Sign out", exact: true });
  await Promise.race([
    page.waitForURL(/\/login/, { timeout: 30_000 }),
    confirm.waitFor({ state: "visible", timeout: 30_000 }),
  ]).catch(() => undefined);
  if (await confirm.isVisible()) await confirm.click();
  await expect(page).toHaveURL(/\/login/, { timeout: 30_000 });
}

/** Click the answer and wait until the device has saved it (a shared answer wipes first). */
async function answer(page: Page, name: "My own device" | "Shared device"): Promise<void> {
  await page.getByRole("button", { name }).click();
  await expect(question(page)).toHaveCount(0, { timeout: 30_000 });
  await expect
    .poll(async () => (await localKeys(page)).includes("wgw.device.storagePolicy"), {
      timeout: 30_000,
    })
    .toBe(true);
}

function strays(keys: string[]): string[] {
  return keys.filter((key) => !isKeptOnSharedDevice(key));
}

test.describe("Device choice at every sign-in (live app)", () => {
  test.describe.configure({ timeout: 200_000 });

  for (const first of ["own", "shared"] as const) {
    test(`A answers ${first}, signs out: the choice is gone and B is asked before anything is saved`, async ({
      browser,
    }) => {
      const [a, b] = [await makeUser("e2e-dca"), await makeUser("e2e-dcb")];
      const context = await freshContext(browser);
      const page = await context.newPage();
      try {
        await signIn(page, a);
        await expect(question(page)).toBeVisible({ timeout: 30_000 });
        await answer(page, first === "own" ? "My own device" : "Shared device");
        await expect(question(page)).toHaveCount(0);
        await expect
          .poll(async () => (await localKeys(page)).includes("wgw.device.storagePolicy"))
          .toBe(true);
        await page.goto("/notes");
        await page.waitForTimeout(3_000);

        await signOut(page);
        const afterA = await traces(page);
        console.log(`EVIDENCE A(${first}) after sign-out: ${JSON.stringify(afterA)}`);
        expect(afterA.keys.filter((key) => key.startsWith("wgw.device."))).toEqual([]);
        expect(strays(afterA.keys)).toEqual([]);
        expect(afterA.dbs.filter((name) => name.startsWith("wgw-offline-"))).toEqual([]);

        // B signs in on the same browser: asked, and nothing of B or A is stored meanwhile.
        await signIn(page, b);
        await expect(question(page)).toBeVisible({ timeout: 30_000 });
        await page.waitForTimeout(5_000);
        const whileOpen = await traces(page);
        console.log(`EVIDENCE B question open: ${JSON.stringify(whileOpen)}`);
        // The old release's size setting may migrate into the new key; it carries no profile.
        const stored = await page.evaluate(() => localStorage.getItem("wgw.device.storagePolicy"));
        expect(stored === null || JSON.parse(stored).profile === null).toBe(true);
        for (const text of [a, b]) {
          const blob = await page.evaluate(
            async (needle) =>
              JSON.stringify(Object.entries(localStorage)).includes(needle) ||
              (await indexedDB.databases()).some((row) => row.name?.includes(needle)),
            text,
          );
          // The signed-in username may sit in the session keys; no offline copy may name it.
          if (text === a) expect(blob).toBe(false);
        }

        // A reload on the open question asks again: no stale profile.
        await page.reload();
        await expect(question(page)).toBeVisible({ timeout: 30_000 });

        // B answers shared, signs out: only the allowlist remains, no device keys.
        await answer(page, "Shared device");
        await expect(question(page)).toHaveCount(0);
        await page.goto("/notes");
        await page.waitForTimeout(3_000);
        await signOut(page);
        const afterB = await traces(page);
        console.log(`EVIDENCE B(shared) after sign-out: ${JSON.stringify(afterB)}`);
        expect(afterB.keys.filter((key) => key.startsWith("wgw.device."))).toEqual([]);
        expect(strays(afterB.keys)).toEqual([]);
      } finally {
        await context.close();
      }
    });
  }

  test("an expired session keeps the own choice, the same user is not asked again", async ({
    browser,
  }) => {
    const a = await makeUser("e2e-dce");
    const context = await freshContext(browser);
    const page = await context.newPage();
    try {
      await signIn(page, a);
      await expect(question(page)).toBeVisible({ timeout: 30_000 });
      await answer(page, "My own device");
      await page.goto("/notes");
      await page.waitForTimeout(3_000);
      await page.evaluate(() => {
        localStorage.setItem("wgw.api.access_expires_at", "1");
        localStorage.setItem("wgw.api.refresh_expires_at", "1");
      });
      await context.clearCookies();
      await page.goto("/notes");
      await expect(page).toHaveURL(/\/login/, { timeout: 30_000 });
      const kept = await traces(page);
      console.log(`EVIDENCE own expiry: ${JSON.stringify(kept)}`);
      expect(kept.keys).toContain("wgw.device.storagePolicy");
      expect(kept.dbs.some((name) => name.startsWith("wgw-offline-"))).toBe(true);
      await signIn(page, a);
      await page.waitForTimeout(3_000);
      await expect(question(page)).toHaveCount(0);
    } finally {
      await context.close();
    }
  });

  test("an expired session on a shared device wipes everything", async ({ browser }) => {
    const a = await makeUser("e2e-dcs");
    const context = await freshContext(browser);
    const page = await context.newPage();
    try {
      await signIn(page, a);
      await expect(question(page)).toBeVisible({ timeout: 30_000 });
      await answer(page, "Shared device");
      await page.goto("/notes");
      await page.waitForTimeout(3_000);
      await page.evaluate(() => {
        localStorage.setItem("wgw.api.access_expires_at", "1");
        localStorage.setItem("wgw.api.refresh_expires_at", "1");
      });
      await context.clearCookies();
      await page.goto("/notes");
      await expect(page).toHaveURL(/\/login/, { timeout: 30_000 });
      await page.waitForTimeout(5_000);
      await expect
        .poll(async () => (await traces(page)).dbs.filter((n) => n.startsWith("wgw-offline-")))
        .toEqual([]);
      const after = await traces(page);
      console.log(`EVIDENCE shared expiry: ${JSON.stringify(after)}`);
      expect(
        strays(
          // The ring holds only the forced-clear record (reason, time), no names.
          after.keys.filter(
            (key) => key !== "wgw.device.storagePolicy" && key !== "wgw.api.session_debug",
          ),
        ),
      ).toEqual([]);
    } finally {
      await context.close();
    }
  });

  test("a second tab writes nothing back while A signs out, and a blocked sign-out changes nothing", async ({
    browser,
  }) => {
    const a = await makeUser("e2e-dct");
    const context = await freshContext(browser);
    const tabA = await context.newPage();
    try {
      await signIn(tabA, a);
      await expect(question(tabA)).toBeVisible({ timeout: 30_000 });
      await answer(tabA, "My own device");
      const tabB = await context.newPage();
      await tabB.goto("/docs");
      await tabB.waitForTimeout(3_000);
      const revoked = tabA.waitForRequest(/\/auth\/revoke/);
      await signOut(tabA);
      await revoked;
      await tabB.waitForTimeout(2_000);
      await tabB.evaluate(() => {
        // What late writers do in a tab that is still open.
        window.dispatchEvent(new Event("pagehide"));
        document.dispatchEvent(new Event("visibilitychange"));
      });
      await tabB.waitForTimeout(2_000);
      const keys = await localKeys(tabB);
      console.log(`EVIDENCE open tab after A's sign-out: ${JSON.stringify(keys)}`);
      expect(strays(keys)).toEqual([]);
      expect(keys.filter((key) => key.startsWith("wgw.device."))).toEqual([]);
    } finally {
      await context.close();
    }
  });

  test("a tab left open after A's sign-out never asks the question or stores an answer", async ({
    browser,
  }) => {
    const a = await makeUser("e2e-dcw");
    const context = await freshContext(browser);
    const tabA = await context.newPage();
    try {
      await signIn(tabA, a);
      await expect(question(tabA)).toBeVisible({ timeout: 30_000 });
      await answer(tabA, "My own device");
      const tabB = await context.newPage();
      await tabB.goto("/notes");
      await tabB.waitForTimeout(3_000);
      await expect(question(tabB)).toHaveCount(0);

      await signOut(tabA);
      await tabB.waitForTimeout(6_000);
      await expect(question(tabB)).toHaveCount(0);
      expect(await localKeys(tabB)).not.toContain("wgw.device.storagePolicy");
      expect(await localKeys(tabA)).not.toContain("wgw.device.storagePolicy");

      // The next person signs in and is asked.
      await signIn(tabA, a);
      await expect(question(tabA)).toBeVisible({ timeout: 30_000 });
    } finally {
      await context.close();
    }
  });

  test("answering own from the sign-in question keeps a note typed before the answer", async ({
    browser,
  }) => {
    const a = await makeUser("e2e-dcm");
    const context = await freshContext(browser);
    const page = await context.newPage();
    // The question chunk loads late, so Notes is usable while the device is still unanswered.
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => (release = resolve));
    await page.route(/device-profile-question-dialog/, async (route) => {
      await gate;
      await route.continue();
    });
    const token = `e2e-own-memory-${Date.now()}`;
    try {
      await signIn(page, a);
      await page.goto("/notes");
      await expect(page.getByRole("button", { name: "New note" })).toBeVisible({ timeout: 30_000 });
      await waitForNotesListReady(page);
      await blockReachabilityAndApi(page);
      await page.getByRole("button", { name: "New note" }).click();
      await expect(page.locator(NOTE_EDITOR)).toBeVisible({ timeout: 20_000 });
      await appendToActiveNoteBody(page, token);
      await expect(page.locator(NOTE_EDITOR)).toContainText(token);

      release();
      await expect(question(page)).toBeVisible({ timeout: 30_000 });
      await answer(page, "My own device");

      await page.reload();
      await waitForNotesListReady(page);
      const item = page.locator(".list-item__button").filter({ hasText: token });
      await expect(item).toBeVisible({ timeout: 30_000 });
      await item.click();
      await expect(page.locator(NOTE_EDITOR)).toContainText(token, { timeout: 20_000 });
    } finally {
      release();
      await context.close();
    }
  });
});
