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
  destroyedShare,
  destroyShareBody,
} from "./helpers/file-shares-jmap";

/**
 * #3223: the open share dialog reads the share again on push (the FileShare type over JMAP).
 * The owner has the dialog open in one tab; a sharee added or removed from a second tab of the
 * same account shows up in, or leaves, the open dialog without a reload.
 *
 * Bound: 8 s, well inside the fallback poll. The share is made only after the first tab's push
 * stream has connected and the dialog has loaded.
 */

const PUSH_BOUND_MS = 8_000;
const RUN = `share-dialog-push-${Date.now().toString(36)}`;
const FILE = `${RUN}.md`;
const FILE_PATH = `/users/${OWNER}/${FILE}`;

test.use({ storageState: { cookies: [], origins: [] }, actionTimeout: 15_000 });

test.afterAll(async () => {
  await unshareQuietly(OWNER, FILE_PATH);
  await removeQuietly(OWNER, [FILE_PATH]);
});

test("a sharee added in another tab appears in the open share dialog on push", async ({
  browser,
}) => {
  await putDoc(OWNER, FILE_PATH, `# ${RUN}\n`);
  const contexts: BrowserContext[] = [];
  try {
    const owner = await openUser(browser, OWNER);
    contexts.push(owner);
    const connected = pushConnected(owner);
    const first = await owner.newPage();
    await first.goto("/drive?view=folder&path=My%20Drive");
    const tile = first
      .getByText(FILE, { exact: true })
      .locator("xpath=ancestor::*[.//button[@aria-label='More actions']][1]");
    await tile.getByRole("button", { name: "More actions" }).click();
    await first.getByRole("menuitem", { name: "Share", exact: true }).click();
    const dialog = first.getByRole("dialog", { name: `Share ${FILE}` });
    await expect(dialog).toBeVisible({ timeout: 30_000 });
    await expect(dialog.getByPlaceholder("Add people or teams…")).toBeVisible({ timeout: 30_000 });
    await connected;
    await expect(dialog.getByText(TEAMMATE)).toHaveCount(0);

    const second = await owner.newPage();
    await second.goto("/drive");

    let sentAt = Date.now();
    const shareId = await shareFromTab(second, FILE_PATH, TEAMMATE);
    await expect(dialog.getByText(TEAMMATE).first()).toBeVisible({ timeout: left(sentAt) });
    const addMs = Date.now() - sentAt;

    sentAt = Date.now();
    await revokeFromTab(second, shareId);
    await expect(dialog.getByText(TEAMMATE)).toHaveCount(0, { timeout: left(sentAt) });
    const removeMs = Date.now() - sentAt;

    test.info().annotations.push({
      type: "push latency",
      description: `add ${addMs} ms, remove ${removeMs} ms`,
    });
  } finally {
    for (const context of contexts) await context.close();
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

async function shareFromTab(page: Page, path: string, sharee: string): Promise<string> {
  const json = await jmapFromTab(
    page,
    createShareBody(OWNER, {
      path,
      kind: "member",
      defaultAccess: "view",
      shareWith: { [sharee]: { access: "view" } },
    }),
  );
  return createdShare(json).id;
}

async function revokeFromTab(page: Page, shareId: string): Promise<void> {
  destroyedShare(await jmapFromTab(page, destroyShareBody(OWNER, shareId)), shareId);
}
