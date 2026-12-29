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
 * #3223: a share the owner makes in their own tab reaches the teammate's open Shared with
 * me on push (the FileShare type over JMAP), and a revoke takes it away again
 * (on the fallback poll for a member, whose list is the FileNode tree).
 *
 * Bound: 8 s, well inside the fallback poll, which runs every 60 s while push is connected.
 * The share is made only after the teammate's tab has connected its push stream and loaded
 * the list, so a pass proves the push path.
 */

const PUSH_BOUND_MS = 8_000;
const FALLBACK_POLL_MS = 75_000;
const RUN = `share-push-${Date.now().toString(36)}`;
const FILE = `${RUN}.md`;
const FILE_PATH = `/users/${OWNER}/${FILE}`;

test.use({ storageState: { cookies: [], origins: [] }, actionTimeout: 15_000 });

test.afterAll(async () => {
  await unshareQuietly(OWNER, FILE_PATH);
  await removeQuietly(OWNER, [FILE_PATH]);
});

test("a share made in one tab appears in the other user's Shared with me on push", async ({
  browser,
}) => {
  await putDoc(OWNER, FILE_PATH, `# ${RUN}\n`);
  const contexts: BrowserContext[] = [];
  try {
    const owner = await openUser(browser, OWNER);
    contexts.push(owner);
    const ownerTab = await owner.newPage();
    await ownerTab.goto("/drive");

    const teammate = await openUser(browser, TEAMMATE);
    contexts.push(teammate);
    const connected = pushConnected(teammate);
    const loaded = treeLoaded(teammate);
    const tab = await teammate.newPage();
    await tab.goto("/drive?view=shared");
    await Promise.all([connected, loaded]);
    await expect(tab.getByText(FILE, { exact: true })).toHaveCount(0);

    let sentAt = Date.now();
    const shareId = await shareFromTab(ownerTab, FILE_PATH, TEAMMATE);
    await expect(tab.getByText(FILE, { exact: true }).first()).toBeVisible({
      timeout: left(sentAt),
    });
    const shareMs = Date.now() - sentAt;

    sentAt = Date.now();
    await revokeFromTab(ownerTab, shareId);
    // A member's Shared with me is the FileNode tree: a revoke reaches it on the fallback
    // poll, not on FileShare push, so only the share itself has the push bound.
    await expect(tab.getByText(FILE, { exact: true })).toHaveCount(0, {
      timeout: FALLBACK_POLL_MS,
    });
    const revokeMs = Date.now() - sentAt;

    test.info().annotations.push({
      type: "push latency",
      description: `share ${shareMs} ms, revoke ${revokeMs} ms`,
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

/** The member's first FileNode tree read: Shared with me is built from the tree, not FileShare/query. */
function treeLoaded(context: BrowserContext): Promise<unknown> {
  return context.waitForEvent("response", {
    predicate: (response) => {
      if (!response.url().endsWith("/api/v1/jmap") || !response.ok()) return false;
      const calls = (response.request().postDataJSON() as { methodCalls?: unknown[][] } | null)
        ?.methodCalls;
      return Boolean(calls?.some(([name]) => String(name).startsWith("FileNode/")));
    },
    timeout: 60_000,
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
