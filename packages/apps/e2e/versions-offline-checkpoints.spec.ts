// Offline checkpoints of version history (Epic #2399, chunk C), against the
// live app and API: an offline stretch reaches the server as versions with
// their device times, rebases when the file moved meanwhile, and a failed
// upload never holds back the save.
import type { Page } from "./helpers/live-test";
import { expect, test } from "./helpers/live-test";
import {
  appendToActiveDocBody,
  expectOfflineIndicator,
  expectPendingDotVisible,
  docsUrlForFile,
  prepareDocsForOfflineSync,
  waitForDocSaved,
} from "./helpers/docs-live";

type ServerVersion = {
  versionId: string;
  parentVersionIds: string[];
  clientTime: string | null;
  sealedAt: string | null;
  label: string | null;
};

const CHECKPOINTS_ROUTE = "**/api/v1/files/versions/checkpoints";
/** Captures run 3 s after the last offline edit; leave room for it. */
const CAPTURE_SETTLE_MS = 4_500;

async function apiJson<T>(page: Page, path: string, init?: RequestInit): Promise<T> {
  return page.evaluate(
    async ({ url, options }) => {
      const accessToken = localStorage.getItem("wgw.api.access_token");
      const response = await fetch(url, {
        ...options,
        headers: { ...(options?.headers ?? {}), Authorization: `Bearer ${accessToken}` },
      });
      if (!response.ok) throw new Error(`${url} answered ${response.status}`);
      return response.json();
    },
    { url: path, options: init },
  ) as Promise<T>;
}

/** The FileNode id of a file in the account, through JMAP. */
async function fileNodeId(page: Page, fileName: string): Promise<string> {
  const session = await apiJson<{ primaryAccounts: Record<string, string> }>(
    page,
    "/api/v1/jmap/session",
  );
  const accountId = session.primaryAccounts["urn:ietf:params:jmap:filenode"];
  const result = await apiJson<{ methodResponses: [string, { ids: string[] }, string][] }>(
    page,
    "/api/v1/jmap",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        using: ["urn:ietf:params:jmap:core", "urn:ietf:params:jmap:filenode"],
        methodCalls: [["FileNode/query", { accountId, filter: { name: fileName } }, "q0"]],
      }),
    },
  );
  const id = result.methodResponses[0]?.[1].ids[0];
  if (!id) throw new Error(`No FileNode named ${fileName}`);
  return id;
}

async function serverVersions(page: Page, nodeId: string): Promise<ServerVersion[]> {
  const body = await apiJson<{ data: { versions: ServerVersion[] } }>(
    page,
    `/api/v1/files/versions?nodeId=${encodeURIComponent(nodeId)}&limit=200`,
  );
  return body.data.versions;
}

const offlineVersions = (versions: ServerVersion[]) =>
  versions.filter((version) => version.clientTime !== null);

/** True when a server version names `tipId` as the offline branch it merged. */
const mergeLinked = (versions: ServerVersion[], tipId: string) =>
  versions.some(
    (version) => version.versionId !== tipId && version.parentVersionIds.slice(1).includes(tipId),
  );

/** The newest offline version (by device time). */
function newestOffline(versions: ServerVersion[]): ServerVersion {
  const sorted = offlineVersions(versions).sort((a, b) =>
    (b.clientTime ?? "").localeCompare(a.clientTime ?? ""),
  );
  const newest = sorted[0];
  if (!newest) throw new Error("No offline versions");
  return newest;
}

async function openSeededDoc(page: Page, tag: string): Promise<{ apiPath: string; name: string }> {
  const name = `e2e-versions-${tag}-${Date.now()}.md`;
  const apiPath = await prepareDocsForOfflineSync(page, name);
  // The first save gives the browser its base (version id + stored text).
  await appendToActiveDocBody(page, ` base-${tag}`);
  await waitForDocSaved(page, apiPath, `base-${tag}`);
  return { apiPath, name };
}

test.describe("Version history: offline checkpoints (live app)", () => {
  test("an offline stretch over two minutes arrives as versions with their device times", async ({
    page,
  }) => {
    test.setTimeout(6 * 60_000);
    const { apiPath, name } = await openSeededDoc(page, "stretch");
    const nodeId = await fileNodeId(page, name);

    await page.context().setOffline(true);
    await expectOfflineIndicator(page);
    const typedAt: number[] = [];
    for (const step of [1, 2, 3]) {
      typedAt.push(Date.now());
      await appendToActiveDocBody(page, ` offline-${step}`);
      await expectPendingDotVisible(page);
      // Past HEAD_IDLE_S (60 s): the next edit opens a new checkpoint.
      if (step < 3) await page.waitForTimeout(70_000);
    }
    await page.waitForTimeout(CAPTURE_SETTLE_MS);

    await page.context().setOffline(false);
    await waitForDocSaved(page, apiPath, "offline-3");

    await expect
      .poll(async () => offlineVersions(await serverVersions(page, nodeId)).length, {
        timeout: 30_000,
      })
      .toBe(3);
    const versions = await serverVersions(page, nodeId);
    const times = offlineVersions(versions)
      .map((version) => Date.parse(version.clientTime!))
      .sort((a, b) => a - b);
    // Each checkpoint keeps the time of its own edits, not the upload time.
    times.forEach((time, index) => {
      expect(Math.abs(time - typedAt[index]!)).toBeLessThan(15_000);
    });
    expect(times[2]! - times[0]!).toBeGreaterThan(120_000);
    await expect
      .poll(
        async () => {
          const latest = await serverVersions(page, nodeId);
          return mergeLinked(latest, newestOffline(latest).versionId);
        },
        { timeout: 30_000 },
      )
      .toBe(true);
  });

  test("checkpoints rebase when another tab kept saving into the head", async ({ browser }) => {
    test.setTimeout(3 * 60_000);
    const authFile = "e2e/.auth/admin.json";
    const offlineContext = await browser.newContext({ storageState: authFile });
    const onlineContext = await browser.newContext({ storageState: authFile });
    const offlinePage = await offlineContext.newPage();
    const onlinePage = await onlineContext.newPage();
    try {
      const { apiPath, name } = await openSeededDoc(offlinePage, "rebase");
      const nodeId = await fileNodeId(offlinePage, name);
      await onlinePage.goto(docsUrlForFile(apiPath));
      await expect(onlinePage.locator(".ProseMirror")).toBeVisible({ timeout: 30_000 });

      const uploads: number[] = [];
      offlinePage.on("response", (response) => {
        if (response.url().includes("/api/v1/files/versions/checkpoints")) {
          uploads.push(response.status());
        }
      });

      await offlineContext.setOffline(true);
      await expectOfflineIndicator(offlinePage);
      await appendToActiveDocBody(offlinePage, " away-edit");
      await expectPendingDotVisible(offlinePage);
      // Let the capture land first, so the run exists when the other tab saves.
      await offlinePage.waitForTimeout(CAPTURE_SETTLE_MS);

      // The other tab saves into the open head twice while this one is away.
      await appendToActiveDocBody(onlinePage, " online-1");
      await waitForDocSaved(onlinePage, apiPath, "online-1");
      await appendToActiveDocBody(onlinePage, " online-2");
      await waitForDocSaved(onlinePage, apiPath, "online-2");

      await offlineContext.setOffline(false);
      await waitForDocSaved(offlinePage, apiPath, "away-edit");
      await expect
        .poll(async () => offlineVersions(await serverVersions(offlinePage, nodeId)).length, {
          timeout: 30_000,
        })
        .toBe(1);
      expect(uploads).toContain(409);
      expect(uploads.at(-1)).toBe(200);
      await expect
        .poll(
          async () => {
            const latest = await serverVersions(offlinePage, nodeId);
            return mergeLinked(latest, newestOffline(latest).versionId);
          },
          { timeout: 30_000 },
        )
        .toBe(true);
      // Only the offline tab's own save merges the tip; the other tab's saves do not.
      const versions = await serverVersions(offlinePage, nodeId);
      const tipId = newestOffline(versions).versionId;
      const mergers = versions.filter((version) =>
        version.parentVersionIds.slice(1).includes(tipId),
      );
      expect(mergers).toHaveLength(1);
    } finally {
      await offlineContext.close();
      await onlineContext.close();
    }
  });

  test("a failed upload never holds back the save; a later upload links the merge", async ({
    page,
  }) => {
    test.setTimeout(3 * 60_000);
    const { apiPath, name } = await openSeededDoc(page, "failed");
    const nodeId = await fileNodeId(page, name);

    let refused = 0;
    await page.route(CHECKPOINTS_ROUTE, async (route) => {
      refused += 1;
      await route.fulfill({ status: 503, body: "" });
    });

    await page.context().setOffline(true);
    await expectOfflineIndicator(page);
    await appendToActiveDocBody(page, " stuck-edit");
    await expectPendingDotVisible(page);
    await page.waitForTimeout(CAPTURE_SETTLE_MS);

    await page.context().setOffline(false);
    await waitForDocSaved(page, apiPath, "stuck-edit");
    await expect.poll(() => refused, { timeout: 30_000 }).toBeGreaterThan(0);
    expect(offlineVersions(await serverVersions(page, nodeId))).toHaveLength(0);

    // The next page load uploads the leftover run with `mergedInto`.
    await page.unroute(CHECKPOINTS_ROUTE);
    await page.goto(docsUrlForFile(apiPath));
    await expect(page.locator(".ProseMirror")).toBeVisible({ timeout: 30_000 });
    await expect
      .poll(async () => offlineVersions(await serverVersions(page, nodeId)).length, {
        timeout: 30_000,
      })
      .toBe(1);
    const versions = await serverVersions(page, nodeId);
    expect(mergeLinked(versions, newestOffline(versions).versionId)).toBe(true);
  });
});
