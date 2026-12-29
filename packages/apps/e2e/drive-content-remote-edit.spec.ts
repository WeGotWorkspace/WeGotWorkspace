// A file changed on another device while this tab has its folder listed (live app, #3222).
//
// Background content sync downloads through the JMAP blob download, which serves only a
// file's current blobId. This tab listed the folder first, so its in-memory listing
// holds the old blobId. The sync must ask for the node again: a download of the old
// blobId answers 404, and the file would be marked failed until its next version.
import type { Response } from "@playwright/test";
import { expect, test, type Page } from "./helpers/live-test";
import { E2E_USERNAME } from "./helpers/notes-live";
import { deleteDriveFile, putDriveFile, seedDriveFolder } from "./helpers/drive-seed";
import { isJmapDownload } from "./helpers/jmap-download";

const RUN = Date.now().toString(36);
const ROOT = `Remote edit ${RUN}`;
const ROOT_API = `/users/${E2E_USERNAME}/${ROOT}`;
const FILE = `notes-${RUN}.bin`;
const FIRST = "first version";
const SECOND = "second version, from another device";
const FOLDER_URL = `/drive?view=folder&path=${encodeURIComponent(`My Drive/${ROOT}`)}`;

/** The stored offline body of `FILE`, or null while there is none. */
async function storedBody(page: Page): Promise<string | null> {
  return page.evaluate(async (name) => {
    for (const info of await indexedDB.databases()) {
      if (!info.name?.startsWith("wgw-offline-")) continue;
      const db = await new Promise<IDBDatabase | null>((resolve) => {
        const request = indexedDB.open(info.name!);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => resolve(null);
      });
      if (!db) continue;
      let body: string | null = null;
      if (db.objectStoreNames.contains("drive_content_blobs")) {
        const rows = await new Promise<Array<{ id: string; blob: Blob }>>((resolve) => {
          const get = db
            .transaction("drive_content_blobs", "readonly")
            .objectStore("drive_content_blobs")
            .getAll();
          get.onsuccess = () => resolve(get.result as never);
          get.onerror = () => resolve([]);
        });
        const row = rows.find((candidate) => candidate.id.endsWith(`/${name}`));
        if (row) body = await row.blob.text();
      }
      db.close();
      if (body !== null) return body;
    }
    return null;
  }, FILE);
}

test.describe("Drive content copy after a remote edit", () => {
  test.afterAll(async () => {
    await deleteDriveFile(`${ROOT_API}/`).catch(() => undefined);
  });

  test("the stored copy follows a change made elsewhere, without a failed download", async ({
    page,
  }) => {
    test.setTimeout(300_000);
    await seedDriveFolder(ROOT_API, []);
    await putDriveFile(`${ROOT_API}/${FILE}`, FIRST, "application/octet-stream");
    const failedDownloads: string[] = [];
    page.on("response", (response: Response) => {
      if (isJmapDownload(response.url()) && response.status() >= 400) {
        failedDownloads.push(`${response.status()} ${response.url()}`);
      }
    });

    // This tab lists the folder (its in-memory listing now holds the first blobId)
    // and stores the first version.
    await page.goto(FOLDER_URL);
    await expect(page.getByText(FILE, { exact: true }).first()).toBeVisible({ timeout: 30_000 });
    await expect.poll(() => storedBody(page), { timeout: 120_000 }).toBe(FIRST);

    // Another device saves a new version; this tab stays open on the folder.
    await putDriveFile(`${ROOT_API}/${FILE}`, SECOND, "application/octet-stream");
    await expect.poll(() => storedBody(page), { timeout: 120_000 }).toBe(SECOND);
    expect(failedDownloads).toEqual([]);

    // Offline after a reload: the listing and the new stored copy are still there.
    await page.addInitScript(() => {
      Object.defineProperty(navigator, "onLine", { configurable: true, get: () => true });
    });
    await page.route("**/*", (route) => {
      const request = route.request();
      const url = new URL(request.url());
      if (request.method() === "HEAD" && url.pathname === "/") return route.abort("failed");
      if (url.pathname.includes("/api/v1/")) return route.abort("failed");
      return route.continue();
    });
    await page.reload();
    await expect(page.getByText(FILE, { exact: true }).first()).toBeVisible({ timeout: 30_000 });
    expect(await storedBody(page)).toBe(SECOND);
  });
});
