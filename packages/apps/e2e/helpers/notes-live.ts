import { expect, type Page, type Route } from "@playwright/test";
import { isNoteUpdate } from "./notes-jmap";

/**
 * The live note body. While the collab session joins, a read-only stand-in shows
 * the served text; only the editable body is the editor a spec may type in or
 * read the collab state from.
 */
export const NOTE_EDITOR = '.ProseMirror[contenteditable="true"]';

export const E2E_USERNAME = process.env.WGW_E2E_USERNAME ?? "admin";
export const E2E_PASSWORD = process.env.WGW_E2E_PASSWORD ?? "storybook-dev";

/** The e2e user's own notebook (the dev install creates it). */
export const E2E_NOTEBOOK_ID = "notes-general";

/**
 * A notebook other than the default one: the dev Team's notebook, which
 * every dev install has (#1925). On a seeded account the first listed note is often
 * outside the default notebook too.
 */
export const E2E_OTHER_NOTEBOOK_ID = "group-team";

type ServerNoteRow = {
  id: string;
  etag?: string;
  title?: string | null;
  body?: string | null;
  status?: string | null;
};

export async function loginToNotes(page: Page): Promise<void> {
  await page.goto("/notes");
  await expect(page.getByRole("button", { name: "New note" })).toBeVisible({ timeout: 30_000 });
  await waitForNotesListReady(page);
  await expect(page.locator('[data-connectivity="online"]')).toBeVisible();
}

/** Drop the notes offline IndexedDB so e2e starts from server bootstrap (avoids stale local-* ids). */
export async function clearNotesOfflineStore(page: Page): Promise<void> {
  await page.evaluate(async () => {
    const username = localStorage.getItem("wgw.offline.notes.username");
    const dbName = username ? `wgw-offline-${username}` : undefined;
    if (!dbName) return;
    await new Promise<void>((resolve, reject) => {
      const request = indexedDB.deleteDatabase(dbName);
      request.onerror = () => reject(request.error ?? new Error("deleteDatabase failed"));
      request.onblocked = () => resolve();
      request.onsuccess = () => resolve();
    });
  });
}

export async function prepareNotesForOfflineSync(page: Page): Promise<void> {
  await loginToNotes(page);
  await clearNotesOfflineStore(page);
  await page.reload();
  await loginToNotes(page);
  await page.getByRole("button", { name: "Refresh notes" }).click();
  await waitForNotesListReady(page);
  if ((await page.locator(".list-item__button").count()) === 0) {
    await seedNoteWithToken(page, `e2e-seed-${Date.now()}`);
  }
}

export async function waitForNotesListReady(page: Page): Promise<void> {
  await expect(page.getByLabel("Loading notes…")).toHaveCount(0, { timeout: 30_000 });
  const refresh = page.getByRole("button", { name: "Refresh notes" });
  if ((await refresh.count()) > 0) {
    await expect(refresh).toBeEnabled({ timeout: 30_000 });
  }
}

export async function expectOfflineIndicator(page: Page): Promise<void> {
  await expect(page.locator('[data-connectivity="offline"]')).toBeVisible({
    timeout: 15_000,
  });
}

export async function openFirstNote(page: Page): Promise<void> {
  await waitForNotesListReady(page);
  const firstNote = page.locator(".list-item__button").first();
  await expect(firstNote).toBeVisible({ timeout: 15_000 });
  await firstNote.click();
  await expect(page.locator(NOTE_EDITOR)).toBeVisible({ timeout: 15_000 });
}

export async function appendToActiveNoteBody(page: Page, text: string): Promise<void> {
  const editor = page.locator(NOTE_EDITOR);
  await editor.click();
  await editor.press("End");
  await editor.pressSequentially(text, { delay: 20 });
}

export async function expectPendingDotVisible(page: Page): Promise<void> {
  // The list re-checks pending bodies every 4s.
  await expect(page.getByRole("img", { name: "Pending sync" })).toBeVisible({ timeout: 20_000 });
}

export async function expectPendingDotHidden(page: Page): Promise<void> {
  await expect(page.getByRole("img", { name: "Pending sync" })).toHaveCount(0, { timeout: 20_000 });
}

export async function expectSyncCompleted(page: Page): Promise<void> {
  await expect(page.getByText("Changes synced")).toBeVisible({ timeout: 20_000 });
  await expectPendingDotHidden(page);
}

/** Block API + same-origin reachability probe (DevTools SW offline shape). Call after an initial online login. */
export async function blockReachabilityAndApi(page: Page): Promise<void> {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "onLine", {
      configurable: true,
      get: () => true,
    });
  });
  await page.route("**/*", blockApiRoute);
  // The service worker sends some API reads itself (`/jmap/session` is coalesced
  // there, push and `/changes` are paced), and a page route never sees those.
  await page.context().route("**/api/v1/**", blockWorkerApiRoute);
}

function blockApiRoute(route: Route) {
  const request = route.request();
  const url = new URL(request.url());
  if (request.method() === "HEAD" && url.pathname === "/") {
    return route.abort("failed");
  }
  if (url.pathname.includes("/api/v1/")) {
    return route.abort("failed");
  }
  return route.continue();
}

function blockWorkerApiRoute(route: Route) {
  return route.request().serviceWorker() ? route.abort("failed") : route.fallback();
}

export async function reloadNotesOffline(page: Page): Promise<void> {
  await page.goto("/notes");
  await waitForNotesListReady(page);
}

export async function restoreNetwork(page: Page): Promise<void> {
  await page.unroute("**/*", blockApiRoute);
  await page.context().unroute("**/api/v1/**", blockWorkerApiRoute);
  await page.evaluate(() => {
    window.dispatchEvent(new Event("focus"));
  });
}

export async function waitForNoteSaved(page: Page, token: string): Promise<void> {
  await expect.poll(() => noteTokenOnServer(page, token), { timeout: 30_000 }).toBe(true);
}

export async function markActiveNoteWithToken(page: Page, token: string): Promise<void> {
  await openFirstNote(page);
  await appendToActiveNoteBody(page, token);
  await waitForNoteSaved(page, token);
}

/** Create an isolated note for destructive e2e flows (avoids wiping shared seed notes). */
export async function seedNoteWithToken(
  page: Page,
  token: string,
  notebookId: string = E2E_NOTEBOOK_ID,
): Promise<void> {
  await page.evaluate(
    async ({ bodyToken, notebookId }) => {
      const accessToken = localStorage.getItem("wgw.api.access_token");
      const response = await fetch("/api/v1/notes/items", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          uid: crypto.randomUUID(),
          notebookId,
          title: `E2E ${bodyToken}`,
          body: bodyToken,
          categories: [],
        }),
      });
      if (!response.ok) {
        throw new Error(`Seed note failed (${response.status}): ${await response.text()}`);
      }
    },
    { bodyToken: token, notebookId },
  );
  await page.getByRole("button", { name: "Refresh notes" }).click();
  await waitForNotesListReady(page);
}

/** Open a note made with {@link seedNoteWithToken} from the list. */
export async function openSeededNote(page: Page, token: string): Promise<void> {
  const item = page.locator(".list-item__button").filter({ hasText: `E2E ${token}` });
  await expect(item).toBeVisible({ timeout: 15_000 });
  await item.click();
  await expect(page.locator(NOTE_EDITOR)).toContainText(token, { timeout: 15_000 });
}

/**
 * Notes in every notebook the e2e user can read, as the server has them
 * (archived ones included). A spec may edit a note outside the default
 * notebook: on a seeded account the first listed note often is.
 */
async function serverNotes(page: Page): Promise<ServerNoteRow[]> {
  return page.evaluate(async () => {
    const accessToken = localStorage.getItem("wgw.api.access_token");
    const headers = { Authorization: `Bearer ${accessToken}` };
    const read = async <T>(path: string): Promise<T> => {
      const response = await fetch(`/api/v1${path}`, { headers });
      if (!response.ok) {
        throw new Error(`GET ${path} failed (${response.status}): ${await response.text()}`);
      }
      return (await response.json()) as T;
    };
    const notebooks = (await read<{ list?: { id: string }[] }>("/notes/notebooks")).list ?? [];
    const rows: ServerNoteRow[] = [];
    for (const { id } of notebooks) {
      const listed = await read<{ list?: ServerNoteRow[] }>(
        `/notes/items?notebookId=${encodeURIComponent(id)}`,
      );
      rows.push(...(listed.list ?? []));
    }
    return rows;
  });
}

function noteHasToken(note: ServerNoteRow, token: string): boolean {
  return [note.title, note.body].filter(Boolean).join(" ").includes(token);
}

export async function archiveActiveNote(page: Page): Promise<void> {
  const archiveResponse = page.waitForResponse(
    (response) => isNoteUpdate(response.request()) && response.ok(),
    { timeout: 35_000 },
  );

  const archiveButton = page
    .locator(".action-bar__right")
    .getByRole("button", { name: "Archive", exact: true });
  if (await archiveButton.isVisible()) {
    await archiveButton.click();
  } else {
    await page.getByRole("button", { name: "More actions" }).click();
    await page.locator(".dropdown-menu__content").getByRole("button", { name: "Archive" }).click();
  }

  await archiveResponse;
}

export async function archiveNoteTokenOnServer(page: Page, token: string): Promise<void> {
  const note = (await serverNotes(page)).find((row) => noteHasToken(row, token));
  if (!note?.etag) throw new Error(`Note with token ${token} not found on server`);
  await page.evaluate(
    async ({ id, etag }) => {
      const accessToken = localStorage.getItem("wgw.api.access_token");
      // Archiving is status CANCELLED; field updates need the note's ETag.
      const response = await fetch(`/api/v1/notes/items/${encodeURIComponent(id)}`, {
        method: "PATCH",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/json",
          "If-Match": etag,
        },
        body: JSON.stringify({ status: "CANCELLED" }),
      });
      if (!response.ok) {
        throw new Error(`Archive PATCH failed (${response.status}): ${await response.text()}`);
      }
    },
    { id: note.id, etag: note.etag },
  );
  await page.getByRole("button", { name: "Refresh notes" }).click();
  await waitForNotesListReady(page);
}

export async function openArchiveView(page: Page, token?: string): Promise<void> {
  await page.getByRole("button", { name: "Archived" }).click();
  await waitForNotesListReady(page);
  if (!token) return;
  await page.getByPlaceholder("Search notes...").fill(token);
  await expect
    .poll(async () => page.locator(".list-item__button").filter({ hasText: token }).count(), {
      timeout: 30_000,
    })
    .toBeGreaterThan(0);
}

export async function deleteFilteredArchivedNotes(page: Page, searchToken: string): Promise<void> {
  await openArchiveView(page, searchToken);

  await page.getByRole("button", { name: "Empty archive" }).click();
  await page.getByRole("button", { name: "Delete" }).click();

  await expect.poll(() => noteTokenOnServer(page, searchToken), { timeout: 45_000 }).toBe(false);
}

export async function noteTokenOnServer(page: Page, token: string): Promise<boolean> {
  return (await serverNotes(page)).some((note) => noteHasToken(note, token));
}
