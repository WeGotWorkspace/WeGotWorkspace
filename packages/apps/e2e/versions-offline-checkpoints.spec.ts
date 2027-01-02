// Offline checkpoints of version history (Epic #2399, chunk C), against the
// live app and API: an offline stretch reaches the server as versions with
// their device times, rebases when the file moved meanwhile, and a failed
// upload never holds back the save.
import type { BrowserContext } from "playwright";
import type { Page } from "./helpers/live-test";
import { expect, test } from "./helpers/live-test";
import {
  appendToActiveDocBody,
  expectOfflineIndicator,
  expectPendingDotVisible,
  docsUrlForFile,
  myDriveDocSearchPath,
  prepareDocsForOfflineSync,
  seedDocAtPath,
  waitForDocSaved,
} from "./helpers/docs-live";

type ServerVersion = {
  versionId: string;
  parentVersionIds: string[];
  clientTime: string | null;
  sealedAt: string | null;
  label: string | null;
  restoredFrom: string | null;
};

/** Checkpoint uploads are `FileVersion/importCheckpoints` calls on the JMAP endpoint (#3225). */
const JMAP_ROUTE = "**/api/v1/jmap";
const isCheckpointImport = (postData: string | null): boolean =>
  (postData ?? "").includes('"FileVersion/importCheckpoints"');
const VERSIONS_USING = ["urn:ietf:params:jmap:core", "urn:wgw:jmap:versions"];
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

type MethodResponses = { methodResponses: [string, Record<string, unknown>, string][] };

/** One `FileVersion` call on the account, through JMAP; throws on a method error. */
async function versionsCall(
  page: Page,
  calls: [string, Record<string, unknown>, string][],
): Promise<MethodResponses["methodResponses"]> {
  const session = await apiJson<{ primaryAccounts: Record<string, string> }>(
    page,
    "/api/v1/jmap/session",
  );
  const accountId = session.primaryAccounts["urn:ietf:params:jmap:filenode"];
  const body = await apiJson<MethodResponses>(page, "/api/v1/jmap", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      using: VERSIONS_USING,
      methodCalls: calls.map(([name, args, id]) => [name, { accountId, ...args }, id]),
    }),
  });
  for (const [name, args] of body.methodResponses) {
    if (name === "error") throw new Error(`JMAP error: ${JSON.stringify(args)}`);
  }
  return body.methodResponses;
}

async function serverVersions(page: Page, nodeId: string): Promise<ServerVersion[]> {
  const responses = await versionsCall(page, [
    ["FileVersion/query", { filter: { nodeId }, limit: 200 }, "q"],
    [
      "FileVersion/get",
      { "#ids": { resultOf: "q", name: "FileVersion/query", path: "/ids" } },
      "g",
    ],
  ]);
  return responses[1]![1].list as ServerVersion[];
}

const offlineVersions = (versions: ServerVersion[]) =>
  versions.filter((version) => version.clientTime !== null);

/** The version that merged `tipId`, polled until the link is set. */
async function expectMergeLinked(page: Page, nodeId: string, token: string): Promise<void> {
  await expect
    .poll(
      async () => {
        const versions = await serverVersions(page, nodeId);
        const tip = offlineVersions(versions).sort((a, b) =>
          (b.clientTime ?? "").localeCompare(a.clientTime ?? ""),
        )[0];
        if (!tip) return "no offline version";
        const merges = versions.filter((version) =>
          version.parentVersionIds.slice(1).includes(tip.versionId),
        );
        if (merges.length !== 1) return `${merges.length} merges`;
        const text = await versionText(page, merges[0]!.versionId);
        return text.includes(token) ? "linked" : "merge lacks the offline edit";
      },
      { timeout: 30_000 },
    )
    .toBe("linked");
}

/** A version's text, from its JMAP blob. */
async function versionText(page: Page, versionId: string): Promise<string> {
  const responses = await versionsCall(page, [["FileVersion/get", { ids: [versionId] }, "g"]]);
  const record = (responses[0]![1].list as { blobId?: string }[])[0];
  if (!record?.blobId) return "";
  const accountId = (
    await apiJson<{ primaryAccounts: Record<string, string> }>(page, "/api/v1/jmap/session")
  ).primaryAccounts["urn:ietf:params:jmap:filenode"];
  return page.evaluate(
    async ({ account, blobId }) => {
      const accessToken = localStorage.getItem("wgw.api.access_token");
      const response = await fetch(
        `/api/v1/jmap/download/${encodeURIComponent(account!)}/${blobId}/version.txt`,
        { headers: { Authorization: `Bearer ${accessToken}` } },
      );
      return response.ok ? response.text() : "";
    },
    { account: accountId, blobId: record.blobId },
  );
}

/** The file's stored text, or null when it cannot be read. */
async function fileText(page: Page, apiPath: string): Promise<string | null> {
  return page.evaluate(async (path) => {
    const accessToken = localStorage.getItem("wgw.api.access_token");
    const response = await fetch(`/api/v1/files/content?path=${encodeURIComponent(path)}`, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    return response.ok ? response.text() : null;
  }, apiPath);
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
    await expectMergeLinked(page, nodeId, "offline-3");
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

      // The HTTP status of each checkpoint import: the JMAP answer carries it on a method error.
      const uploads: number[] = [];
      offlinePage.on("response", (response) => {
        if (!response.url().includes("/api/v1/jmap")) return;
        if (!isCheckpointImport(response.request().postData())) return;
        void response
          .json()
          .then((body: MethodResponses) => {
            const [name, args] = body.methodResponses[0] ?? [];
            uploads.push(name === "error" ? Number(args?.status ?? 500) : 200);
          })
          .catch(() => uploads.push(response.status()));
      });

      await offlineContext.setOffline(true);
      await expectOfflineIndicator(offlinePage);
      await appendToActiveDocBody(offlinePage, " away-edit");
      await expectPendingDotVisible(offlinePage);
      // The checkpoint is stored before the other tab saves.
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
      // Only the save that carries the offline edit names the offline tip.
      await expectMergeLinked(offlinePage, nodeId, "away-edit");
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
    await page.route(JMAP_ROUTE, async (route) => {
      if (!isCheckpointImport(route.request().postData())) return route.fallback();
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
    await page.unroute(JMAP_ROUTE);
    await page.goto(docsUrlForFile(apiPath));
    await expect(page.locator(".ProseMirror")).toBeVisible({ timeout: 30_000 });
    await expect
      .poll(async () => offlineVersions(await serverVersions(page, nodeId)).length, {
        timeout: 30_000,
      })
      .toBe(1);
    await expectMergeLinked(page, nodeId, "stuck-edit");
  });
});

const AUTH_FILE = "e2e/.auth/admin.json";
const MY_DRIVE_URL = `/drive?view=folder&path=${encodeURIComponent("My Drive")}`;

/** Pins a file in My Drive from its row menu, without opening it. */
async function pinInMyDrive(page: Page, name: string): Promise<void> {
  await page.goto(MY_DRIVE_URL);
  const row = page
    .getByText(name, { exact: true })
    .first()
    .locator("xpath=ancestor::*[.//button[@aria-label='More actions']][1]");
  await expect(row).toBeVisible({ timeout: 30_000 });
  await row.getByRole("button", { name: "More actions" }).click();
  const menu = page.getByRole("menu");
  const pinItem = menu.getByRole("menuitem", { name: "Make available offline" });
  const removeItem = menu.getByRole("menuitem", { name: "Remove offline copy" });
  await expect(pinItem.or(removeItem)).toBeVisible();
  // Drive's background sync may keep the file offline first; then the item flips under the click.
  await pinItem.click({ timeout: 5_000 }).catch(() => page.keyboard.press("Escape"));
  await expectAvailableOffline(page, name);
}

/** The file has a Docs offline copy in this browser. */
async function expectAvailableOffline(page: Page, name: string): Promise<void> {
  await expect
    .poll(
      async () =>
        (await offlineRows<{ id: string }>(page, "docs_availability")).some((r) =>
          r.id.endsWith(`/${name}`),
        ),
      { timeout: 30_000 },
    )
    .toBe(true);
}

/** Rows of one offline store of this account, read straight from IndexedDB. */
async function offlineRows<T>(page: Page, store: string): Promise<T[]> {
  return page.evaluate(async (name) => {
    const rows: unknown[] = [];
    for (const info of await indexedDB.databases()) {
      if (!info.name?.startsWith("wgw-offline-")) continue;
      const db = await new Promise<IDBDatabase | null>((resolve) => {
        const request = indexedDB.open(info.name!);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => resolve(null);
      });
      if (!db) continue;
      if (db.objectStoreNames.contains(name)) {
        rows.push(
          ...(await new Promise<unknown[]>((resolve) => {
            const get = db.transaction(name, "readonly").objectStore(name).getAll();
            get.onsuccess = () => resolve(get.result);
            get.onerror = () => resolve([]);
          })),
        );
      }
      db.close();
    }
    return rows;
  }, store) as Promise<T[]>;
}

/** Client-side route change, so it works while the browser is offline. */
async function navigateInApp(page: Page, path: string): Promise<void> {
  await page.evaluate((next) => {
    history.pushState({}, "", next);
    dispatchEvent(new PopStateEvent("popstate"));
  }, path);
}

async function nameVersion(page: Page, nodeId: string, name: string): Promise<string> {
  const responses = await versionsCall(page, [
    ["FileVersion/set", { create: { named: { nodeId, name } } }, "s"],
  ]);
  const created = responses[0]![1].created as Record<string, { versionId: string }> | undefined;
  if (!created?.named) throw new Error(`Naming failed: ${JSON.stringify(responses[0]![1])}`);
  return created.named.versionId;
}

async function restoreIn(page: Page, versionId: string): Promise<string> {
  await expect
    .poll(() => page.evaluate(() => typeof (window as RestoreWindow).__wgwRestoreVersion), {
      timeout: 30_000,
    })
    .toBe("function");
  return page.evaluate((id) => (window as RestoreWindow).__wgwRestoreVersion!(id), versionId);
}

type RestoreWindow = Window & { __wgwRestoreVersion?: (versionId: string) => Promise<string> };

test.describe("Version history: offline restore and pinned files (live app)", () => {
  test("an offline restore arrives once, as its own restored version after the text before it", async ({
    page,
  }) => {
    test.setTimeout(4 * 60_000);
    const stamp = Date.now();
    const v1 = `v1-${stamp}`;
    const v2 = `v2-${stamp}`;
    const gone = `gone-${stamp}`;
    const { apiPath, name } = await openSeededDoc(page, "restore");
    const nodeId = await fileNodeId(page, name);
    await pinInMyDrive(page, name);
    await page.goto(docsUrlForFile(apiPath));
    // Type only once the room has loaded the saved text.
    await expect(page.locator(".ProseMirror")).toContainText("base-restore", { timeout: 30_000 });
    await expect(page.locator('[data-connectivity="online"]')).toBeVisible();

    await appendToActiveDocBody(page, ` ${v1}`);
    await waitForDocSaved(page, apiPath, v1);
    const restoredVersion = await nameVersion(page, nodeId, `before ${stamp}`);
    await appendToActiveDocBody(page, ` ${v2}`);
    await waitForDocSaved(page, apiPath, v2);

    // A short offline stretch: its upload fills the offline history cache of the pinned file.
    await page.context().setOffline(true);
    await expectOfflineIndicator(page);
    await appendToActiveDocBody(page, " warm");
    await page.waitForTimeout(CAPTURE_SETTLE_MS);
    await page.context().setOffline(false);
    await waitForDocSaved(page, apiPath, "warm");
    await expect
      .poll(
        async () =>
          (await offlineRows<{ id: string }>(page, "version_cache")).some(
            (row) => row.id === `content:${restoredVersion}`,
          ),
        { timeout: 30_000 },
      )
      .toBe(true);

    await page.context().setOffline(true);
    await expectOfflineIndicator(page);
    await appendToActiveDocBody(page, ` ${gone}`);
    await expectPendingDotVisible(page);
    expect(await restoreIn(page, restoredVersion)).toBe("pending");
    await expect(page.locator(".ProseMirror")).not.toContainText(v2);

    await page.context().setOffline(false);
    // The reconnect save lands the restored text, as a merge of the restore checkpoint.
    await expect
      .poll(
        async () => {
          const text = await fileText(page, apiPath);
          if (text === null) return "unreadable";
          return text.includes(v1) && !text.includes(v2) && !text.includes(gone)
            ? "restored"
            : text;
        },
        { timeout: 30_000 },
      )
      .toBe("restored");
    await expectMergeLinked(page, nodeId, v1);
    await expect
      .poll(
        async () =>
          (await serverVersions(page, nodeId)).filter((v) => v.restoredFrom === restoredVersion)
            .length,
        { timeout: 45_000 },
      )
      .toBeGreaterThan(0);
    // Give a second record (the reconnect save) time to show up, then count again.
    await page.waitForTimeout(5_000);
    const versions = await serverVersions(page, nodeId);
    const restores = versions.filter((v) => v.restoredFrom === restoredVersion);
    expect(restores).toHaveLength(1);
    const restoredText = await versionText(page, restores[0]!.versionId);
    expect(restoredText).toContain(v1);
    expect(restoredText).not.toContain(v2);
    expect(restoredText).not.toContain(gone);
    // The text before the restore stays a version of its own.
    const before = await Promise.all(
      offlineVersions(versions)
        .filter((v) => v.versionId !== restores[0]!.versionId)
        .map((v) => versionText(page, v.versionId)),
    );
    expect(before.some((text) => text.includes(gone))).toBe(true);
  });

  test("a file pinned without opening keeps offline edits as versions", async ({ browser }) => {
    test.setTimeout(3 * 60_000);
    const token = `pinned-edit-${Date.now()}`;
    let seeded: { apiPath: string; name: string };
    let nodeId: string;
    const seeder: BrowserContext = await browser.newContext({ storageState: AUTH_FILE });
    try {
      // Another browser writes the file, so the server keeps its collab state (sidecar).
      const seedPage = await seeder.newPage();
      seeded = await openSeededDoc(seedPage, "pinned");
      nodeId = await fileNodeId(seedPage, seeded.name);
    } finally {
      await seeder.close();
    }
    const { apiPath, name } = seeded;
    const room = apiPath.replace(/^\/+/, "");

    const context = await browser.newContext({ storageState: AUTH_FILE });
    try {
      const page = await context.newPage();
      await pinInMyDrive(page, name);
      // The pin alone gives this browser a base to keep offline edits against.
      await expect
        .poll(
          async () =>
            (
              await offlineRows<{ room: string; kind: string }>(page, "version_checkpoint_bases")
            ).some((row) => row.room === room && row.kind === "latest"),
          { timeout: 30_000 },
        )
        .toBe(true);
      // A reload drops what the pin left in memory. Another Doc, opened online, loads the
      // editor code (the dev server serves it on demand) without reading this file.
      const other = myDriveDocSearchPath(`e2e-versions-other-${Date.now()}.md`);
      await seedDocAtPath(`/${other}`, "# Other\n");
      await page.goto(docsUrlForFile(`/${other}`));
      await expect(page.locator(".ProseMirror")).toContainText("Other", { timeout: 30_000 });

      await context.setOffline(true);
      await navigateInApp(page, docsUrlForFile(apiPath));
      await expect(page.locator(".ProseMirror")).toBeVisible({ timeout: 30_000 });
      await expectOfflineIndicator(page);
      await appendToActiveDocBody(page, ` ${token}`);
      await expectPendingDotVisible(page);
      await page.waitForTimeout(CAPTURE_SETTLE_MS);
      await context.setOffline(false);
      await waitForDocSaved(page, apiPath, token);
      await expect
        .poll(async () => offlineVersions(await serverVersions(page, nodeId)).length, {
          timeout: 30_000,
        })
        .toBe(1);
      await expectMergeLinked(page, nodeId, token);
    } finally {
      await context.close();
    }
  });
});
