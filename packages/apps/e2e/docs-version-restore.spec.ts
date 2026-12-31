// Version restore in an open editor (Epic #2399, chunk B) and outside writes (#1349): a
// restore by one browser, or a write from outside, keeps the blocks, rows and cells that did
// not change, so another browser's offline edits to them survive when it reconnects. No
// history panel yet: the dev build exposes `window.__wgwRestoreVersion`.
import type { Browser, BrowserContext, Page } from "playwright";
import { expect, test } from "./helpers/live-test";
import { docsUrlForFile, expectEditorContains, expectOfflineIndicator } from "./helpers/docs-live";
import { putDoc, readDoc, removeQuietly } from "./helpers/docs-matrix";
import { api, openUser, OWNER } from "./helpers/live-matrix";
import {
  expectFileHas,
  expectShown,
  openSheet,
  putSheet,
  typeInto,
  ycsv,
} from "./helpers/sheets-live";

test.describe.configure({ timeout: 180_000 });

const TEAM_ROOT = "/groups/team";
const SEED = "# Plan\n\nalpha beta\n\ngamma delta\n";

/** The file's node id, found by its (unique) name. */
async function nodeIdOf(fileName: string): Promise<string> {
  const session = (await api(OWNER, "GET", "/jmap/session")).json as {
    primaryAccounts: Record<string, string>;
  };
  const accountId = session.primaryAccounts["urn:ietf:params:jmap:filenode"];
  const { json } = await api(OWNER, "POST", "/jmap", {
    using: ["urn:ietf:params:jmap:core", "urn:ietf:params:jmap:filenode"],
    methodCalls: [["FileNode/query", { accountId, filter: { name: fileName } }, "q0"]],
  });
  const ids = (json as { methodResponses: [string, { ids: string[] }][] }).methodResponses[0]![1]
    .ids;
  expect(ids).toHaveLength(1);
  return ids[0] as string;
}

/** Names the file's current version and returns its id. */
async function nameVersion(apiPath: string, name: string): Promise<string> {
  const nodeId = await nodeIdOf(apiPath.split("/").pop() as string);
  let versionId = "";
  await expect
    .poll(
      async () => {
        const res = await api(OWNER, "POST", "/jmap", {
          using: ["urn:ietf:params:jmap:core", "urn:wgw:jmap:versions"],
          methodCalls: [
            ["FileVersion/set", { accountId: OWNER, create: { named: { nodeId, name } } }, "s"],
          ],
        });
        const [, args] =
          (res.json as { methodResponses?: [string, Record<string, unknown>][] })
            ?.methodResponses?.[0] ?? [];
        const created = args?.created as Record<string, { versionId?: string }> | undefined;
        versionId = created?.named?.versionId ?? "";
        return versionId !== "" ? "named" : `${res.status} ${JSON.stringify(args ?? null)}`;
      },
      { timeout: 30_000 },
    )
    .toBe("named");
  return versionId;
}

async function restoreIn(page: Page, versionId: string): Promise<string> {
  await expect
    .poll(() => page.evaluate(() => typeof window.__wgwRestoreVersion), { timeout: 30_000 })
    .toBe("function");
  return page.evaluate((id) => window.__wgwRestoreVersion!(id), versionId);
}

/**
 * A signed-in context without the peer mesh: `setOffline` does not stop WebRTC between two
 * local contexts, so an "offline" peer would still sync with the other one.
 */
async function openAlone(browser: Browser): Promise<BrowserContext> {
  const context = await openUser(browser, OWNER);
  await context.addInitScript(() => {
    Object.defineProperty(window, "RTCPeerConnection", { value: undefined });
  });
  return context;
}

async function openDoc(context: BrowserContext, apiPath: string): Promise<Page> {
  const page = await context.newPage();
  await page.goto(docsUrlForFile(apiPath));
  await expect(page.locator(".ProseMirror")).toBeVisible({ timeout: 30_000 });
  await expect(page.locator('[data-connectivity="online"]')).toBeVisible({ timeout: 30_000 });
  return page;
}

/** Types at the end of the paragraph that holds `inBlock`. */
async function typeAtEndOf(page: Page, inBlock: string, text: string): Promise<void> {
  await page.locator(".ProseMirror p", { hasText: inBlock }).click();
  await page.keyboard.press("End");
  await page.keyboard.type(text, { delay: 20 });
}

const count = (text: string, part: string) => text.split(part).length - 1;

async function expectServerDoc(
  apiPath: string,
  check: (text: string) => boolean,
  what: string,
): Promise<string> {
  let last = "";
  try {
    await expect
      .poll(
        async () => {
          last = (await readDoc(OWNER, apiPath)) ?? "";
          return check(last);
        },
        { timeout: 45_000 },
      )
      .toBe(true);
  } catch {
    throw new Error(`${what}: not so after 45 s. Stored text:\n${last}`);
  }
  return last;
}

test.describe("Version restore keeps offline edits (live app)", () => {
  test("Doc: an offline edit survives a restore made in another browser", async ({ browser }) => {
    const stamp = Date.now();
    const apiPath = `${TEAM_ROOT}/e2e-restore-${stamp}.md`;
    const offline = ` offline${stamp}`;
    const later = `later${stamp}`;
    await putDoc(OWNER, apiPath, SEED);
    const a = await openAlone(browser);
    const b = await openAlone(browser);
    try {
      const pageA = await openDoc(a, apiPath);
      const pageB = await openDoc(b, apiPath);
      const versionId = await nameVersion(apiPath, `before ${stamp}`);

      // A version later than the named one: A adds a paragraph.
      await pageA.locator(".ProseMirror p", { hasText: "gamma delta" }).click();
      await pageA.keyboard.press("End");
      await pageA.keyboard.press("Enter");
      await pageA.keyboard.type(later, { delay: 20 });
      await expectServerDoc(apiPath, (t) => t.includes(later), "A's paragraph is saved");
      await expectEditorContains(pageB, later);

      // B goes offline and types into a paragraph the restore keeps.
      await b.setOffline(true);
      await expectOfflineIndicator(pageB);
      await typeAtEndOf(pageB, "gamma delta", offline);

      expect(await restoreIn(pageA, versionId)).toBe("saved");
      await expectServerDoc(apiPath, (t) => !t.includes(later), "the restore is saved");

      await b.setOffline(false);
      const stored = await expectServerDoc(
        apiPath,
        (t) => t.includes(`gamma delta${offline}`),
        "B's offline typing reaches the file",
      );
      expect(stored).not.toContain(later);
      expect(count(stored, "alpha beta")).toBe(1);
      expect(count(stored, "gamma delta")).toBe(1);
      await expectEditorContains(pageA, offline.trim());

      // A cold browser opens the restored document with the offline edit.
      const cold = await openAlone(browser);
      try {
        const pageC = await openDoc(cold, apiPath);
        await expectEditorContains(pageC, offline.trim());
        expect(await pageC.locator(".ProseMirror").innerText()).not.toContain(later);
      } finally {
        await cold.close();
      }
    } finally {
      await a.close();
      await b.close();
      await removeQuietly(OWNER, [apiPath]);
    }
  });

  test("Doc: an offline edit survives a write from outside (#1349)", async ({ browser }) => {
    const stamp = Date.now();
    const apiPath = `${TEAM_ROOT}/e2e-outside-${stamp}.md`;
    const offline = ` offline${stamp}`;
    const outside = `outside${stamp}`;
    const online = ` online${stamp}`;
    await putDoc(OWNER, apiPath, SEED);
    const a = await openAlone(browser);
    const b = await openAlone(browser);
    try {
      const pageA = await openDoc(a, apiPath);
      const pageB = await openDoc(b, apiPath);
      // An edit in the app first, so the file has a stored collab state to detect against.
      await typeAtEndOf(pageA, "alpha beta", online);
      await expectServerDoc(apiPath, (t) => t.includes(online), "A's edit is saved");
      await expectEditorContains(pageB, online.trim());

      await b.setOffline(true);
      await expectOfflineIndicator(pageB);
      await typeAtEndOf(pageB, "gamma delta", offline);

      // WebDAV write: the first paragraph changes, the second stays.
      await putDoc(OWNER, apiPath, `# Plan\n\nalpha beta${online} ${outside}\n\ngamma delta\n`);
      // A has no local work: on its next read it takes the outside text in quietly, with
      // the identity restore, and saves. (A browser with local work that reads it first
      // gets the "outside change" question instead.)
      await pageA.reload();
      await expectEditorContains(pageA, outside);
      await expect(pageA.getByRole("status", { name: "Unsaved changes" })).toHaveCount(0, {
        timeout: 20_000,
      });
      await pageA.waitForTimeout(3_000);

      await b.setOffline(false);
      const stored = await expectServerDoc(
        apiPath,
        (t) => t.includes(`gamma delta${offline}`) && t.includes(outside),
        "the outside write and B's offline typing are both in the file",
      );
      expect(count(stored, "alpha beta")).toBe(1);
      expect(count(stored, "gamma delta")).toBe(1);
      expect(count(stored, outside)).toBe(1);
      await expectEditorContains(pageB, outside);
      await pageA.reload();
      await expectEditorContains(pageA, offline.trim());
    } finally {
      await a.close();
      await b.close();
      await removeQuietly(OWNER, [apiPath]);
    }
  });

  test("Doc: an undo saves without another keystroke, and a later restore keeps it once", async ({
    browser,
  }) => {
    const stamp = Date.now();
    const apiPath = `${TEAM_ROOT}/e2e-undo-save-${stamp}.md`;
    const typed = `undone${stamp}`;
    await putDoc(OWNER, apiPath, SEED);
    const a = await openAlone(browser);
    const b = await openAlone(browser);
    try {
      const pageA = await openDoc(a, apiPath);
      const versionId = await nameVersion(apiPath, `before ${stamp}`);

      // A types a paragraph and waits until the server has it.
      await pageA.locator(".ProseMirror p", { hasText: "gamma delta" }).click();
      await pageA.keyboard.press("End");
      await pageA.keyboard.press("Enter");
      await pageA.keyboard.type(typed, { delay: 20 });
      await expectServerDoc(apiPath, (t) => t.includes(typed), "A's paragraph is saved");

      // Undo until the paragraph is gone, then type nothing else: the undo alone is saved.
      await expect
        .poll(
          async () => {
            await pageA.keyboard.press("ControlOrMeta+z");
            return (await pageA.locator(".ProseMirror").innerText()).includes(typed);
          },
          { timeout: 20_000, intervals: [300] },
        )
        .toBe(false);
      await expectServerDoc(apiPath, (t) => !t.includes(typed), "the undo is saved");
      await pageA.reload();
      await expect(pageA.locator(".ProseMirror")).toBeVisible({ timeout: 30_000 });
      await expect(pageA.locator(".ProseMirror")).not.toContainText(typed);

      // B restores the version from before the paragraph: the text is there once, not twice.
      const pageB = await openDoc(b, apiPath);
      // B may still be catching up: either way the restore must not bring the paragraph back.
      expect(["saved", "unchanged"]).toContain(await restoreIn(pageB, versionId));
      const stored = await expectServerDoc(
        apiPath,
        (t) => !t.includes(typed) && count(t, "gamma delta") === 1,
        "the document holds the version once",
      );
      expect(count(stored, "alpha beta")).toBe(1);
      await expect(pageA.locator(".ProseMirror")).not.toContainText(typed);
    } finally {
      await a.close();
      await b.close();
      await removeQuietly(OWNER, [apiPath]);
    }
  });

  test("Doc: Restore from the panel, then Undo in the toast, in every tab", async ({ browser }) => {
    const stamp = Date.now();
    const apiPath = `${TEAM_ROOT}/e2e-undo-toast-${stamp}.md`;
    const later = `later${stamp}`;
    const name = `before ${stamp}`;
    await putDoc(OWNER, apiPath, SEED);
    const a = await openAlone(browser);
    try {
      const pageA = await openDoc(a, apiPath);
      await nameVersion(apiPath, name);
      await typeAtEndOf(pageA, "gamma delta", ` ${later}`);
      await expectServerDoc(apiPath, (t) => t.includes(later), "the later text is saved");
      const tab2 = await openDoc(a, apiPath);
      await expectEditorContains(tab2, later);

      await pageA.getByRole("button", { name: "Version history" }).click();
      await pageA.getByRole("complementary", { name: "Version history" }).getByText(name).click();
      await pageA
        .getByRole("toolbar", { name: "Version history" })
        .getByRole("button", {
          name: "Restore",
        })
        .click();
      await pageA.getByRole("alertdialog").getByRole("button", { name: "Restore" }).click();
      await expectServerDoc(apiPath, (t) => !t.includes(later), "the restore is saved");

      await pageA
        .getByRole("region", { name: /App notifications/ })
        .getByRole("button", { name: "Undo" })
        .click();
      await expectServerDoc(apiPath, (t) => t.includes(later), "the undo of the restore is saved");
      await expectEditorContains(tab2, later);
      await pageA.reload();
      await expectEditorContains(pageA, later);
    } finally {
      await a.close();
      await removeQuietly(OWNER, [apiPath]);
    }
  });

  test("Doc: after typing, the toast's Undo keeps the typing", async ({ browser }) => {
    const stamp = Date.now();
    const apiPath = `${TEAM_ROOT}/e2e-undo-after-edit-${stamp}.md`;
    const later = `later${stamp}`;
    const after = `after${stamp}`;
    const name = `before ${stamp}`;
    await putDoc(OWNER, apiPath, SEED);
    const a = await openAlone(browser);
    try {
      const pageA = await openDoc(a, apiPath);
      await nameVersion(apiPath, name);
      await typeAtEndOf(pageA, "gamma delta", ` ${later}`);
      await expectServerDoc(apiPath, (t) => t.includes(later), "the later text is saved");

      await pageA.getByRole("button", { name: "Version history" }).click();
      await pageA.getByRole("complementary", { name: "Version history" }).getByText(name).click();
      await pageA
        .getByRole("toolbar", { name: "Version history" })
        .getByRole("button", {
          name: "Restore",
        })
        .click();
      await pageA.getByRole("alertdialog").getByRole("button", { name: "Restore" }).click();
      await expectServerDoc(apiPath, (t) => !t.includes(later), "the restore is saved");

      // The save lands before the version view closes; until then its text is on the page too.
      await expect(pageA.getByRole("toolbar", { name: "Version history" })).toHaveCount(0);
      await typeAtEndOf(pageA, "alpha beta", ` ${after}`);
      await pageA
        .getByRole("region", { name: /App notifications/ })
        .getByRole("button", { name: "Undo" })
        .click();
      await expect(pageA.getByText(/You edited after the restore/)).toBeVisible();
      const stored = await expectServerDoc(apiPath, (t) => t.includes(after), "the typing is kept");
      expect(stored).not.toContain(later);
    } finally {
      await a.close();
      await removeQuietly(OWNER, [apiPath]);
    }
  });

  test("Sheet: an offline cell edit survives a restore", async ({ browser }) => {
    const stamp = Date.now();
    const apiPath = `${TEAM_ROOT}/e2e-restore-${stamp}.ycsv`;
    const token = `off${stamp}`;
    await putSheet(
      OWNER,
      apiPath,
      ycsv(
        "blad",
        [{ ref: "naam" }, { ref: "aantal" }],
        [
          ["appel", "1"],
          ["peer", "2"],
        ],
      ),
    );
    const a = await openAlone(browser);
    const b = await openAlone(browser);
    try {
      const pageA = await a.newPage();
      const pageB = await b.newPage();
      await openSheet(pageA, apiPath);
      await openSheet(pageB, apiPath);
      const versionId = await nameVersion(apiPath, `before ${stamp}`);

      // Later: A renames the first row's fruit.
      await typeInto(pageA, "naam1", `kiwi${stamp}`);
      await expectFileHas(OWNER, apiPath, [`kiwi${stamp},1`]);

      await b.setOffline(true);
      await expectOfflineIndicator(pageB);
      await typeInto(pageB, "aantal2", token);
      await expectShown(pageB, 2, 2, token);

      expect(await restoreIn(pageA, versionId)).toBe("saved");
      await expect
        .poll(async () => (await readDoc(OWNER, apiPath)) ?? "", { timeout: 45_000 })
        .not.toContain(`kiwi${stamp}`);

      await b.setOffline(false);
      await expectFileHas(OWNER, apiPath, ["appel,1", `peer,${token}`], 45_000);
      const stored = (await readDoc(OWNER, apiPath)) ?? "";
      expect(stored).not.toContain(`kiwi${stamp}`);
      expect(count(stored, "peer")).toBe(1);
      await pageA.reload();
      await expect(pageA.getByTestId("namebox")).toBeVisible({ timeout: 30_000 });
      await expectShown(pageA, 2, 2, token, 30_000);
      await expectShown(pageA, 1, 1, "appel");
    } finally {
      await a.close();
      await b.close();
      await removeQuietly(OWNER, [apiPath]);
    }
  });

  test("Sheet: an offline cell edit survives a write from outside", async ({ browser }) => {
    const stamp = Date.now();
    const apiPath = `${TEAM_ROOT}/e2e-outside-${stamp}.ycsv`;
    const token = `off${stamp}`;
    const columns = [{ ref: "naam" }, { ref: "aantal" }];
    const book = (rows: string[][]) => ycsv("blad", columns, rows);
    await putSheet(
      OWNER,
      apiPath,
      book([
        ["appel", "1"],
        ["peer", "2"],
        ["kiwi", "3"],
      ]),
    );
    const a = await openAlone(browser);
    const b = await openAlone(browser);
    try {
      const pageA = await a.newPage();
      const pageB = await b.newPage();
      await openSheet(pageA, apiPath);
      await openSheet(pageB, apiPath);
      // An edit in the app first, so the file has a stored collab state to detect against.
      await typeInto(pageA, "naam1", `cherry${stamp}`);
      await expectFileHas(OWNER, apiPath, [`cherry${stamp},1`]);
      await expectShown(pageB, 1, 1, `cherry${stamp}`, 30_000);

      await b.setOffline(true);
      await expectOfflineIndicator(pageB);
      await typeInto(pageB, "aantal3", token);
      await expectShown(pageB, 3, 2, token);

      // WebDAV write: the second row changes, the third stays as B's cell expects.
      await putSheet(
        OWNER,
        apiPath,
        book([
          [`cherry${stamp}`, "1"],
          ["peer", "22"],
          ["kiwi", "3"],
        ]),
      );
      // A has no local work: on its next read it takes the outside text in, with the
      // identity restore, and saves.
      await pageA.reload();
      await expect(pageA.getByTestId("namebox")).toBeVisible({ timeout: 30_000 });
      await expectShown(pageA, 2, 2, "22", 30_000);
      await pageA.waitForTimeout(3_000);

      await b.setOffline(false);
      await expectFileHas(OWNER, apiPath, ["peer,22", `kiwi,${token}`], 45_000);
      const stored = (await readDoc(OWNER, apiPath)) ?? "";
      expect(count(stored, "peer")).toBe(1);
      expect(count(stored, "kiwi")).toBe(1);
      expect(count(stored, token)).toBe(1);
      await pageA.reload();
      await expect(pageA.getByTestId("namebox")).toBeVisible({ timeout: 30_000 });
      await expectShown(pageA, 2, 2, "22", 30_000);
      await expectShown(pageA, 3, 2, token, 30_000);
    } finally {
      await a.close();
      await b.close();
      await removeQuietly(OWNER, [apiPath]);
    }
  });
});

declare global {
  interface Window {
    __wgwRestoreVersion?: (versionId: string) => Promise<string>;
  }
}
