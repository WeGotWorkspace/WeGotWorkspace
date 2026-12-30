import type { Browser, BrowserContext, Page, Request } from "playwright";
import { expect, test } from "./helpers/live-test";
import {
  docsUrlForFile,
  docTokenOnServer,
  expectEditorContains,
  myDriveDocSearchPath,
} from "./helpers/docs-live";
import { closeSessions, openUsers, shareWithViewer, uploadMarkdown } from "./helpers/rtc-chaos";

/**
 * #3215: a line typed just before the typing tab goes away (a reload or a close, inside the
 * 2 s save delay) reaches the server without anyone typing again. Before the fix the other
 * tab showed the line but never saved it, because a tab saved only its own edits.
 */

test.describe.configure({ timeout: 120_000 });

/** Longest wait for the line to land: the quiet delay of a peer save plus one round trip. */
const SAVED_WITHIN_MS = 25_000;

type Client = { context: BrowserContext; page: Page; puts: string[] };

function trackPuts(page: Page, puts: string[]): void {
  page.on("request", (request: Request) => {
    if (request.method() === "PUT" && request.url().includes("/files/collaboration")) {
      puts.push(request.url());
    }
  });
}

async function openClient(browser: Browser): Promise<Client> {
  const context = await browser.newContext({ storageState: "e2e/.auth/admin.json" });
  const page = await context.newPage();
  const puts: string[] = [];
  trackPuts(page, puts);
  return { context, page, puts };
}

async function openDoc(page: Page, apiPath: string): Promise<void> {
  await page.goto(docsUrlForFile(apiPath));
  await expect(page.locator('.ProseMirror[contenteditable="true"]')).toBeVisible({
    timeout: 30_000,
  });
  await expect(page.locator('[data-connectivity="online"]')).toBeVisible();
}

/**
 * Types a new paragraph at the very end in one go. Cmd+End does not move a contenteditable
 * caret on macOS Chromium, so the caret goes to the end through the editor's own command.
 */
async function typeLineAtEnd(page: Page, text: string): Promise<void> {
  const editor = page.locator('.ProseMirror[contenteditable="true"]').first();
  await editor.click();
  await page.evaluate(() => {
    const root = document.querySelector(".ProseMirror") as
      (HTMLElement & { editor?: { commands: { focus: (at: "end") => boolean } } }) | null;
    root?.editor?.commands.focus("end");
  });
  await page.keyboard.press("Enter");
  await page.keyboard.insertText(text);
}

async function expectSavedWithoutTyping(page: Page, apiPath: string, token: string) {
  await expect
    .poll(() => docTokenOnServer(page, apiPath, token), {
      timeout: SAVED_WITHIN_MS,
      message: `${token} reaches the server with no further edit`,
    })
    .toBe(true);
}

async function freshDoc(label: string): Promise<{ apiPath: string; stamp: number }> {
  const stamp = Date.now();
  const apiPath = `/${myDriveDocSearchPath(`reload-before-save-${label}-${stamp}.md`)}`;
  await uploadMarkdown(apiPath, "Reload before save\n\nThe uploaded line.");
  return { apiPath, stamp };
}

test("a second tab of the same browser: the first tab reloads right after typing", async ({
  browser,
}) => {
  const { apiPath, stamp } = await freshDoc("tab");
  const first = await openClient(browser);
  await openDoc(first.page, apiPath);
  const second = await first.context.newPage();
  await openDoc(second, apiPath);

  const token = `TAB-RELOAD-${stamp}`;
  await typeLineAtEnd(first.page, token);
  await expectEditorContains(second, token);
  const putsBeforeReload = first.puts.length;
  await first.page.reload();
  // The scenario needs the save delay cut short: the typing tab never sent its save.
  expect(putsBeforeReload).toBe(0);
  await expect(first.page.locator('.ProseMirror[contenteditable="true"]')).toBeVisible({
    timeout: 30_000,
  });
  await expectEditorContains(first.page, token);

  await expectSavedWithoutTyping(second, apiPath, token);
  await first.context.close();
});

test("a peer in another browser: the typing tab reloads right after typing", async ({
  browser,
}) => {
  const { apiPath, stamp } = await freshDoc("peer");
  const typist = await openClient(browser);
  const peer = await openClient(browser);
  await openDoc(typist.page, apiPath);
  await openDoc(peer.page, apiPath);

  const token = `PEER-RELOAD-${stamp}`;
  await typeLineAtEnd(typist.page, token);
  await expectEditorContains(peer.page, token);
  const putsBeforeReload = typist.puts.length;
  await typist.page.reload();
  expect(putsBeforeReload).toBe(0);
  await expect(typist.page.locator('.ProseMirror[contenteditable="true"]')).toBeVisible({
    timeout: 30_000,
  });
  await expectEditorContains(typist.page, token);

  await expectSavedWithoutTyping(peer.page, apiPath, token);
  await typist.context.close();
  await peer.context.close();
});

test("a peer in another browser: the typing tab closes right after typing", async ({ browser }) => {
  const { apiPath, stamp } = await freshDoc("close");
  const typist = await openClient(browser);
  const peer = await openClient(browser);
  await openDoc(typist.page, apiPath);
  await openDoc(peer.page, apiPath);

  const token = `PEER-CLOSE-${stamp}`;
  await typeLineAtEnd(typist.page, token);
  await expectEditorContains(peer.page, token);
  const putsBeforeClose = typist.puts.length;
  await typist.context.close();
  expect(putsBeforeClose).toBe(0);

  await expectSavedWithoutTyping(peer.page, apiPath, token);
  // Exactly one copy lands, and the peer's view still holds it once.
  const text = await peer.page.locator(".ProseMirror").innerText();
  expect(text.split(token).length - 1).toBe(1);
  await peer.context.close();
});

/**
 * A typist types a line and closes; its save never reaches the server. `preparePeer` runs on the remaining peer
 * before it opens the document (to delay or break its lazy orphan-save chunk), and `afterClose`
 * once the typist is gone. Returns what is needed to wait for the line on the server.
 */
async function orphanLineFromClosedTypist(
  browser: Browser,
  label: string,
  preparePeer: (peer: Client) => Promise<void>,
  afterClose: (peer: Client) => Promise<void> = async () => undefined,
): Promise<{ peer: Client; apiPath: string; token: string; errors: string[] }> {
  const { apiPath, stamp } = await freshDoc(label);
  const typist = await openClient(browser);
  const peer = await openClient(browser);
  const errors: string[] = [];
  peer.page.on("pageerror", (error) => errors.push(error.message));
  await preparePeer(peer);
  // The typist's save never reaches the server, however slow the page is to open.
  await typist.page.route("**/files/collaboration**", (route) =>
    route.request().method() === "PUT" ? route.abort("internetdisconnected") : route.fallback(),
  );
  await openDoc(typist.page, apiPath);
  await openDoc(peer.page, apiPath);
  const token = `${label.toUpperCase()}-${stamp}`;
  await typeLineAtEnd(typist.page, token);
  await expectEditorContains(peer.page, token);
  await typist.context.close();
  await afterClose(peer);
  return { peer, apiPath, token, errors };
}

const WATCH_CHUNK = "**/*docs-collab-orphan-save-watch*";

test("lazy watch: a peer whose orphan-save code loads late still saves the line", async ({
  browser,
}) => {
  let release = () => {};
  const released = new Promise<void>((resolve) => (release = resolve));
  let held = 0;
  const { peer, apiPath, token } = await orphanLineFromClosedTypist(
    browser,
    "late",
    async ({ page }) => {
      await page.route(WATCH_CHUNK, async (route) => {
        held += 1;
        await released;
        await route.continue();
      });
    },
  );
  // Everything above happened before the peer's watch existed.
  expect(held).toBeGreaterThan(0);
  release();
  await expectSavedWithoutTyping(peer.page, apiPath, token);
  await peer.context.close();
});

test("lazy watch: offline when the quiet spell ends, the line is saved once back online", async ({
  browser,
}) => {
  const { peer, apiPath, token } = await orphanLineFromClosedTypist(
    browser,
    "offline",
    async () => undefined,
    async ({ context }) => context.setOffline(true),
  );
  // Past the quiet spell and its stagger while offline: nothing can be sent.
  await peer.page.waitForTimeout(15_000);
  expect(peer.puts).toHaveLength(0);
  await peer.context.setOffline(false);
  await expectSavedWithoutTyping(peer.page, apiPath, token);
  await peer.context.close();
});

test("lazy watch: the chunk request fails once, the retry loads it and saves the line", async ({
  browser,
}) => {
  let requests = 0;
  const { peer, apiPath, token, errors } = await orphanLineFromClosedTypist(
    browser,
    "chunk-fail",
    async ({ page }) => {
      await page.route(WATCH_CHUNK, async (route) => {
        requests += 1;
        if (requests === 1) await route.abort("internetdisconnected");
        else await route.continue();
      });
    },
  );
  await expectSavedWithoutTyping(peer.page, apiPath, token);
  expect(requests).toBeGreaterThan(1);
  expect(errors).toEqual([]);
  await peer.context.close();
});

test("lazy watch: the chunk is gone after a deploy; nothing is lost and a reload saves", async ({
  browser,
}) => {
  const { peer, apiPath, token, errors } = await orphanLineFromClosedTypist(
    browser,
    "chunk-gone",
    async ({ page }) => {
      await page.route(WATCH_CHUNK, (route) => route.fulfill({ status: 404, body: "" }));
    },
  );
  // While the old file is missing this tab cannot take over, but it keeps the line and shows
  // no error: no save goes out and the editor still holds it.
  await peer.page.waitForTimeout(15_000);
  expect(peer.puts).toHaveLength(0);
  expect(errors).toEqual([]);
  await expectEditorContains(peer.page, token);
  // The new service worker reloads an idle tab after a deploy; the reloaded tab loads the
  // new chunk and saves the line from its local copy.
  await peer.page.unroute(WATCH_CHUNK);
  await peer.page.reload();
  await expect(peer.page.locator('.ProseMirror[contenteditable="true"]')).toBeVisible({
    timeout: 30_000,
  });
  await expectSavedWithoutTyping(peer.page, apiPath, token);
  await peer.context.close();
});

test("a viewer never saves the line an editor left unsaved", async ({ browser }) => {
  const stamp = Date.now();
  const apiPath = `/users/admin/reload-before-save-viewer-${stamp}.md`;
  await uploadMarkdown(apiPath, "Reload before save\n\nThe uploaded line.");
  const sessions = await openUsers(browser, ["admin", "member"]);
  const [owner, viewer] = sessions;
  try {
    await owner.page.goto("/docs");
    await shareWithViewer(owner.page, apiPath, viewer.username);
    const viewerPuts: string[] = [];
    trackPuts(viewer.page, viewerPuts);
    await owner.page.goto(docsUrlForFile(apiPath));
    await expect(owner.page.locator('.ProseMirror[contenteditable="true"]')).toBeVisible({
      timeout: 30_000,
    });
    await viewer.page.goto(docsUrlForFile(apiPath));
    await expect(viewer.page.locator('.ProseMirror[contenteditable="false"]')).toBeVisible({
      timeout: 30_000,
    });

    const token = `VIEWER-SEES-${stamp}`;
    await typeLineAtEnd(owner.page, token);
    await expectEditorContains(viewer.page, token);
    await owner.context.close();
    // Past the quiet spell and a stagger: a viewer's save could only fail (403) and show
    // "access lost", so it sends none.
    await viewer.page.waitForTimeout(SAVED_WITHIN_MS);
    expect(viewerPuts).toEqual([]);
  } finally {
    await closeSessions(...sessions);
  }
});

/** Past the quiet spell and a second tab's stagger (8 s + 3 s), with a margin. */
const PAST_QUIET_MS = 14_000;

async function typeAndLetAuthorSave(
  author: Client,
  other: Client,
  apiPath: string,
  token: string,
): Promise<void> {
  await typeLineAtEnd(author.page, token);
  await expectEditorContains(other.page, token);
  await expect.poll(() => author.puts.length, { timeout: 15_000 }).toBeGreaterThan(0);
  await expect
    .poll(() => docTokenOnServer(other.page, apiPath, token), { timeout: 15_000 })
    .toBe(true);
}

test("no extra save: the author saved, then closed a second later", async ({ browser }) => {
  const { apiPath, stamp } = await freshDoc("saved-closed");
  const author = await openClient(browser);
  const other = await openClient(browser);
  await openDoc(author.page, apiPath);
  await openDoc(other.page, apiPath);

  await typeAndLetAuthorSave(author, other, apiPath, `SAVED-CLOSED-${stamp}`);
  await other.page.waitForTimeout(1_000);
  // A real tab close runs pagehide, which removes the author's awareness state at once;
  // closing the context alone would leave it to time out after 30 s.
  await author.page.evaluate(() => window.dispatchEvent(new Event("pagehide")));
  await other.page.waitForTimeout(1_000);
  await author.context.close();
  await other.page.waitForTimeout(PAST_QUIET_MS);
  expect(other.puts).toEqual([]);
  await other.context.close();
});

test("no extra save: the author saved and stays open", async ({ browser }) => {
  const { apiPath, stamp } = await freshDoc("saved-open");
  const author = await openClient(browser);
  const other = await openClient(browser);
  await openDoc(author.page, apiPath);
  await openDoc(other.page, apiPath);

  await typeAndLetAuthorSave(author, other, apiPath, `SAVED-OPEN-${stamp}`);
  await other.page.waitForTimeout(PAST_QUIET_MS);
  expect(other.puts).toEqual([]);
  await author.context.close();
  await other.context.close();
});
