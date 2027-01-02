import { type BrowserContext, expect, type Page, test } from "./helpers/live-test";
import {
  openUser,
  OWNER,
  putDoc,
  removeQuietly,
  TEAMMATE,
  unshareQuietly,
} from "./helpers/docs-matrix";
import {
  createShareBody,
  createdShare,
  FILE_SHARE_USING,
  updatedShare,
  updateShareBody,
} from "./helpers/file-shares-jmap";

/**
 * #3223: the share dialog reads its path again on a FileShare push. The owner has the dialog
 * open in one tab; a sharee added from a second tab of the same sign-in shows up in the open
 * dialog without a reload, and leaves it again when the grant is removed.
 *
 * Bound: 8 s, well inside the fallback poll, which runs every 60 s while push is connected.
 * Each change is made only after the dialog's tab has connected its push stream and the
 * dialog has read its path, so a pass proves the push path.
 */

const PUSH_BOUND_MS = 8_000;
const RUN = `dialog-push-${Date.now().toString(36)}`;
const FILE = `${RUN}.md`;
const FILE_PATH = `/users/${OWNER}/${FILE}`;

test.use({ storageState: { cookies: [], origins: [] }, actionTimeout: 15_000 });

test.afterAll(async () => {
  await unshareQuietly(OWNER, FILE_PATH);
  await removeQuietly(OWNER, [FILE_PATH]);
});

test("a sharee added in another tab shows in the open share dialog on push", async ({
  browser,
}) => {
  await putDoc(OWNER, FILE_PATH, `# ${RUN}\n`);
  const owner = await openUser(browser, OWNER);
  try {
    const connected = pushConnected(owner);
    const dialogTab = await owner.newPage();
    await dialogTab.goto("/drive?view=folder&path=My%20Drive");
    const tile = dialogTab
      .getByText(FILE, { exact: true })
      .locator("xpath=ancestor::*[.//button[@aria-label='More actions']][1]");
    await tile.getByRole("button", { name: "More actions" }).click({ timeout: 30_000 });
    // Listen from the Share click on, so the read waited for is the dialog's own.
    const atPathRead = jmapResponse(owner, "FileSharePath/get");
    await dialogTab.getByRole("menuitem", { name: "Share", exact: true }).click();
    const dialog = dialogTab.getByRole("dialog", { name: new RegExp(`Share ${FILE}`) });
    await expect(dialog).toBeVisible();
    await Promise.all([connected, atPathRead]);

    const writer = await owner.newPage();
    await writer.goto("/drive");
    const teammateName = await displayNameOf(writer, TEAMMATE);
    await expect(dialog.getByText(teammateName, { exact: true })).toHaveCount(0);

    let sentAt = Date.now();
    const share = createdShare(
      await jmapFromTab(
        writer,
        createShareBody(OWNER, {
          path: FILE_PATH,
          kind: "member",
          defaultAccess: "view",
          shareWith: { [TEAMMATE]: { access: "view" } },
        }),
      ),
    );
    await expect(dialog.getByText(teammateName, { exact: true }).first()).toBeVisible({
      timeout: left(sentAt),
    });
    const addMs = Date.now() - sentAt;

    sentAt = Date.now();
    updatedShare(
      await jmapFromTab(
        writer,
        updateShareBody(OWNER, share.id, {
          updatedAt: share.updatedAt,
          shareWith: { [TEAMMATE]: null },
        }),
      ),
      share.id,
    );
    await expect(dialog.getByText(teammateName, { exact: true })).toHaveCount(0, {
      timeout: left(sentAt),
    });
    const removeMs = Date.now() - sentAt;

    test.info().annotations.push({
      type: "push latency",
      description: `add ${addMs} ms, remove ${removeMs} ms`,
    });
  } finally {
    await owner.close();
  }
});

function left(sentAt: number): number {
  return Math.max(1, PUSH_BOUND_MS - (Date.now() - sentAt));
}

function pushConnected(context: BrowserContext): Promise<unknown> {
  return context.waitForEvent("response", {
    predicate: (response) => /\/jmap\/events\//.test(response.url()) && response.status() === 200,
    timeout: 30_000,
  });
}

function jmapResponse(context: BrowserContext, method: string): Promise<unknown> {
  return context.waitForEvent("response", {
    predicate: (response) => {
      if (!response.url().endsWith("/api/v1/jmap") || !response.ok()) return false;
      const calls = (response.request().postDataJSON() as { methodCalls?: unknown[][] } | null)
        ?.methodCalls;
      return Boolean(calls?.some(([name]) => name === method));
    },
    timeout: 30_000,
  });
}

/** One JMAP request from the page's own sign-in. */
async function jmapFromTab(page: Page, body: unknown): Promise<unknown> {
  const result = await page.evaluate(async (jmapBody) => {
    const accessToken = localStorage.getItem("wgw.api.access_token");
    const response = await fetch("/api/v1/jmap", {
      method: "POST",
      headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
      body: JSON.stringify(jmapBody),
    });
    return { ok: response.ok, text: await response.text() };
  }, body);
  expect(result.ok, result.text).toBeTruthy();
  return JSON.parse(result.text);
}

/** The name the dialog shows for a person, from the same principal search it uses. */
async function displayNameOf(page: Page, username: string): Promise<string> {
  const json = (await jmapFromTab(page, {
    using: FILE_SHARE_USING,
    methodCalls: [["FileShare/searchPrincipals", { accountId: OWNER, query: username }, "0"]],
  })) as { methodResponses: [string, { list?: { principal?: string; displayName?: string }[] }][] };
  const list = json.methodResponses[0]?.[1].list ?? [];
  const found = list.find((entry) => entry.principal === username);
  expect(found?.displayName, JSON.stringify(list)).toBeTruthy();
  return found!.displayName!;
}
