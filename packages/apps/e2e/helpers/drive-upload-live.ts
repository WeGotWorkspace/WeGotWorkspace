import { expect, type Locator, type Page } from "./live-test";
import { E2E_USERNAME, expectOfflineIndicator } from "./notes-live";

export const API = process.env.WGW_E2E_API_URL ?? "http://127.0.0.1:9080";
export const FULL = "The server is full";
export const WAITING_SPACE = "Waiting for space on the server";
export const GONE = "The folder no longer exists";

export function uploadInput(page: Page) {
  return page.locator('input[type="file"][aria-label="Upload files"]');
}

export async function openMyDrive(page: Page): Promise<void> {
  await page.goto("/drive?view=folder&path=My%20Drive");
  await expect(uploadInput(page)).toBeAttached({ timeout: 30_000 });
  await expect(page.locator('[data-connectivity="online"]')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText("Loading folder…")).toHaveCount(0, { timeout: 30_000 });
  await expectFolderKnownOffline(page);
}

/**
 * The device knows the id of a folder (the home folder when `folder` is left
 * out). The home folder's id is written when the first tree sync of the account
 * has finished, a subfolder's when the sync has listed it. That takes longer the
 * more files the account holds (every spec of a run adds its own). Before that,
 * a file picked offline is refused with "This folder is not available offline
 * yet", so a fixed pause after the listing paints is not enough.
 */
export async function expectFolderKnownOffline(page: Page, folder?: string): Promise<void> {
  await expect
    .poll(
      () =>
        page.evaluate(
          ([username, sub]) =>
            new Promise<boolean>((resolve) => {
              const request = indexedDB.open(`wgw-offline-${username!.toLowerCase()}`);
              request.onerror = () => resolve(false);
              request.onsuccess = () => {
                const db = request.result;
                const store = sub ? "drive_entries" : "meta";
                if (!db.objectStoreNames.contains(store)) {
                  db.close();
                  return resolve(false);
                }
                const get = db
                  .transaction(store, "readonly")
                  .objectStore(store)
                  .get(sub ? `users/${username}/${sub}` : "drive:folder-node-ids");
                get.onerror = () => {
                  db.close();
                  resolve(false);
                };
                get.onsuccess = () => {
                  db.close();
                  if (sub) return resolve(Boolean(get.result?.nodeId));
                  try {
                    const known = JSON.parse(get.result?.value ?? "{}") as Record<string, string>;
                    resolve(Boolean(known[`users/${username}`]));
                  } catch {
                    resolve(false);
                  }
                };
              };
            }),
          [E2E_USERNAME, folder ?? ""],
        ),
      { timeout: 90_000, message: `the folder ${folder ?? "(home)"} is known offline` },
    )
    .toBe(true);
}

/**
 * A tag edit made offline is in the outbox of the device. The screen shows the
 * edit before it is stored, so a reload straight after the edit can still lose
 * it: wait for the stored row, as a person who sees the row change would not
 * need to.
 */
export async function expectTagsQueued(page: Page): Promise<void> {
  await expect
    .poll(
      () =>
        page.evaluate(
          (username) =>
            new Promise<boolean>((resolve) => {
              const request = indexedDB.open(`wgw-offline-${username.toLowerCase()}`);
              request.onerror = () => resolve(false);
              request.onsuccess = () => {
                const db = request.result;
                if (!db.objectStoreNames.contains("outbox")) {
                  db.close();
                  return resolve(false);
                }
                const all = db.transaction("outbox", "readonly").objectStore("outbox").getAll();
                all.onerror = () => {
                  db.close();
                  resolve(false);
                };
                all.onsuccess = () => {
                  db.close();
                  resolve((all.result as Array<{ op?: string }>).some((row) => row.op === "tags"));
                };
              };
            }),
          E2E_USERNAME,
        ),
      { timeout: 30_000, message: "the tag edit is in the outbox" },
    )
    .toBe(true);
}

export async function pickFile(page: Page, name: string): Promise<void> {
  await uploadInput(page).setInputFiles({
    name,
    mimeType: "text/plain",
    buffer: Buffer.from(`drive upload errors ${name}`),
  });
}

/** Offline in a way a reload survives: only fetch, XHR and event streams fail. */
export async function goOfflineKeepingShell(page: Page): Promise<void> {
  await page.context().route("**/*", (route) => {
    const type = route.request().resourceType();
    return type === "fetch" || type === "xhr" || type === "eventsource"
      ? route.abort("internetdisconnected")
      : route.fallback();
  });
  await page.evaluate(() => {
    sessionStorage.setItem("e2e-offline", "1");
    window.dispatchEvent(new Event("offline"));
  });
  await expectOfflineIndicator(page);
}

export async function goOnlineAgain(page: Page): Promise<void> {
  await page.context().unrouteAll({ behavior: "ignoreErrors" });
  await page.evaluate(() => {
    sessionStorage.removeItem("e2e-offline");
    window.dispatchEvent(new Event("online"));
  });
  await expect(page.locator('[data-connectivity="online"]')).toBeVisible({ timeout: 30_000 });
}

export function uniqueName(label: string): string {
  return `e2e-upload-${label}-${Date.now()}`;
}

/** Entries of a folder on the server (name and type). Needs the page to be online. */
export async function serverList(
  page: Page,
  folder: string,
): Promise<{ name: string; type: string }[]> {
  return page.evaluate(
    async ([username, sub]) => {
      const token = localStorage.getItem("wgw.api.access_token");
      const path = sub ? `/users/${username}/${sub}` : `/users/${username}`;
      const response = await fetch(`/api/v1/files/children?path=${encodeURIComponent(path)}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (response.status === 404) return [];
      if (!response.ok) throw new Error(`Listing failed (${response.status})`);
      const payload = (await response.json()) as {
        data: { files: { name: string; type: string }[] };
      };
      return payload.data.files;
    },
    [E2E_USERNAME, folder],
  );
}

export async function namesIn(page: Page, folder: string): Promise<string[]> {
  return (await serverList(page, folder)).map((entry) => entry.name);
}

export type FileNodeRow = { id: string; name: string; parentId: string | null };

/**
 * A change made on the server by "another device": plain requests with the
 * page's token. They bypass the page routes that keep the first tab offline,
 * and no second app tab runs an uploader that would race the queued file.
 */
export async function jmapFileNodes(page: Page, method: string, args: Record<string, unknown>) {
  const [result] = await jmapFileNodeCalls(page, [[method, args]]);
  return result!;
}

/** Several method calls in one request; the results come back in call order. */
async function jmapFileNodeCalls(
  page: Page,
  calls: [string, Record<string, unknown>][],
): Promise<Record<string, unknown>[]> {
  const token = await page.evaluate(() => localStorage.getItem("wgw.api.access_token"));
  const headers = { Authorization: `Bearer ${token}`, Accept: "application/json" };
  const session = (await (
    await page.context().request.get(`${API}/api/v1/jmap/session`, { headers })
  ).json()) as {
    apiUrl: string;
    primaryAccounts: Record<string, string>;
  };
  const accountId = session.primaryAccounts["urn:ietf:params:jmap:filenode"]!;
  const response = await page.context().request.post(session.apiUrl, {
    headers,
    data: {
      using: ["urn:ietf:params:jmap:core", "urn:ietf:params:jmap:filenode"],
      methodCalls: calls.map(([method, args], index) => [
        method,
        { accountId, ...args },
        `c${index}`,
      ]),
    },
  });
  expect(response.ok()).toBe(true);
  const body = (await response.json()) as {
    methodResponses: [string, Record<string, unknown>, string][];
  };
  return calls.map(([method], index) => {
    const [name, result] = body.methodResponses[index]!;
    expect(name, JSON.stringify(result)).toBe(method);
    return result;
  });
}

/**
 * The nodes a `FileNode/query` filter matches. Never `FileNode/get` with
 * `ids: null`: the server refuses that once the account holds more nodes than
 * maxObjectsInGet (500), which other specs' files reach.
 */
export async function queryFileNodes(
  page: Page,
  filter: Record<string, unknown>,
): Promise<FileNodeRow[]> {
  const [, got] = await jmapFileNodeCalls(page, [
    ["FileNode/query", { filter }],
    ["FileNode/get", { "#ids": { resultOf: "c0", name: "FileNode/query", path: "/ids" } }],
  ]);
  return got!.list as FileNodeRow[];
}

export async function findNode(
  page: Page,
  name: string,
  parentId?: string | null,
): Promise<FileNodeRow> {
  const nodes = await queryFileNodes(page, { name });
  const found = nodes.find(
    (node) => node.name === name && (parentId === undefined || node.parentId === parentId),
  );
  expect(found, `folder ${name} on the server`).toBeDefined();
  return found!;
}

export async function renameFolderOnServer(page: Page, from: string, to: string): Promise<void> {
  const node = await findNode(page, from);
  const result = await jmapFileNodes(page, "FileNode/set", { update: { [node.id]: { name: to } } });
  expect(result.updated).toBeTruthy();
}

/** Moves the folder into the root's `.Trash`, as the app's Delete does. */
export async function trashFolderOnServer(page: Page, name: string): Promise<void> {
  const node = await findNode(page, name);
  const [root] = ((await jmapFileNodes(page, "FileNode/get", { ids: [node.parentId] })).list ??
    []) as FileNodeRow[];
  let trash = (await queryFileNodes(page, { name: ".Trash" })).find((n) => n.parentId === root!.id);
  if (!trash) {
    const created = await jmapFileNodes(page, "FileNode/set", {
      create: { t0: { parentId: root!.id, name: ".Trash" } },
    });
    trash = (created.created as Record<string, FileNodeRow>).t0!;
  }
  const result = await jmapFileNodes(page, "FileNode/set", {
    update: { [node.id]: { parentId: trash.id } },
  });
  expect(result.updated).toBeTruthy();
}

export async function createFolder(page: Page, name: string): Promise<void> {
  await page.getByRole("button", { name: "New folder", exact: true }).click();
  await page.getByPlaceholder("Folder name").fill(name);
  await page.getByRole("button", { name: "Create folder" }).click();
  await expect(page.getByText(name, { exact: true })).toBeVisible({ timeout: 30_000 });
  await expect.poll(() => namesIn(page, ""), { timeout: 30_000 }).toContain(name);
}

export async function openFolder(page: Page, name: string): Promise<void> {
  await page.getByRole("button", { name, exact: true }).dblclick();
  await expect(page).toHaveURL(new RegExp(encodeURIComponent(name)), { timeout: 30_000 });
  await expect(uploadInput(page)).toBeAttached({ timeout: 30_000 });
  await expect(page.getByText("Loading folder…")).toHaveCount(0, { timeout: 30_000 });
  await page.waitForTimeout(2_000);
}

export async function openUploads(page: Page): Promise<void> {
  await page.getByRole("button", { name: /^Uploads/ }).click();
}

export function uploadRow(page: Page, name: string) {
  return page.locator(".drive-uploads__row", { hasText: name });
}

/** A row's action lives in its "More actions" menu (Retry, Choose another folder, Remove). */
export async function chooseUploadRowAction(
  page: Page,
  row: Locator,
  action: string,
): Promise<void> {
  await row.getByRole("button", { name: "More actions" }).click();
  await page.getByRole("menuitem", { name: action, exact: true }).click();
}

/** The longer explanation of a row's status sits in the tooltip of its status tag. */
export async function expectUploadRowTip(page: Page, row: Locator, text: string): Promise<void> {
  await row.locator(".drive-uploads__status").hover();
  await expect(page.getByRole("tooltip").filter({ hasText: text }).first()).toBeVisible();
}

/** Tab 1 makes folder `folder`, opens it, goes offline and queues `file` there. */
export async function queueIntoFolder(page: Page, folder: string, file: string): Promise<Page> {
  await openMyDrive(page);
  await createFolder(page, folder);
  const other = await page.context().newPage();
  await openMyDrive(other);
  await openFolder(page, folder);
  await goOfflineKeepingShell(page);
  await expect(page).toHaveURL(new RegExp(encodeURIComponent(folder)));
  await pickFile(page, file);
  await expect(page.getByText(file, { exact: true })).toBeVisible();
  return other;
}

/** The tests below rely on the page's `navigator.onLine` following `sessionStorage`. */
export async function installOnlineFlag(context: {
  addInitScript: (script: () => void) => Promise<void>;
}): Promise<void> {
  await context.addInitScript(() => {
    Object.defineProperty(Navigator.prototype, "onLine", {
      configurable: true,
      get: () => sessionStorage.getItem("e2e-offline") !== "1",
    });
  });
}
