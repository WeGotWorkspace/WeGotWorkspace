import { expect, test, type BrowserContext } from "./helpers/live-test";
import { blockReachabilityAndApi } from "./helpers/notes-live";
import { api, chatMessageId, openUser, OWNER, TEAMMATE, type Tab } from "./helpers/live-matrix";

/**
 * Chat in `lean` storage (#2642): a channel nobody has open is backfilled to its
 * newest page (200 messages). Opening it later pages the older history in, and the
 * cache keeps all of it, so the channel reads whole offline.
 */

const PAGE = 200;
const HISTORY = PAGE + 15;

test.use({ storageState: { cookies: [], origins: [] }, actionTimeout: 15_000 });

async function sharedChannel(name: string): Promise<string> {
  const res = await api(OWNER, "POST", "/chat/channels", { name, kind: "channel" });
  if (res.status >= 300) throw new Error(`create channel ${res.status}`);
  const id = (res.json as { id: string }).id;
  const share = await api(OWNER, "PATCH", `/chat/channels/${encodeURIComponent(id)}`, {
    shareWith: { [TEAMMATE]: { mayRead: true, mayWrite: true, mayShare: false, mayDelete: false } },
  });
  if (share.status >= 300) throw new Error(`share channel ${share.status}`);
  return id;
}

async function post(channelId: string, body: string): Promise<string> {
  const id = chatMessageId();
  const res = await api(OWNER, "POST", `/chat/channels/${encodeURIComponent(channelId)}/messages`, {
    id,
    body,
  });
  if (res.status >= 300) throw new Error(`post ${res.status}: ${JSON.stringify(res.json)}`);
  return id;
}

/** Message ids of one channel in the tab's offline cache. */
async function cachedCount(tab: Tab, channelId: string): Promise<number> {
  return tab.evaluate(async (channel) => {
    const user = localStorage.getItem("wgw.offline.meet-chat.username");
    if (!user) return 0;
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(`wgw-offline-${user.trim().toLowerCase()}`);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    if (![...db.objectStoreNames].includes("meet_chat_messages")) {
      db.close();
      return 0;
    }
    const rows = await new Promise<{ channelId: string }[]>((resolve) => {
      const request = db
        .transaction("meet_chat_messages")
        .objectStore("meet_chat_messages")
        .getAll();
      request.onsuccess = () => resolve(request.result as { channelId: string }[]);
      request.onerror = () => resolve([]);
    });
    db.close();
    return rows.filter((row) => row.channelId === channel).length;
  }, channelId);
}

async function openChannel(tab: Tab, channelId: string): Promise<void> {
  await tab.goto(`/meet/channels/${channelId}`);
  await expect(tab.getByRole("textbox").last()).toBeVisible({ timeout: 60_000 });
}

async function leanContext(
  browser: Parameters<typeof openUser>[0],
  user: string,
): Promise<BrowserContext> {
  const context = await openUser(browser, user);
  await context.addInitScript(() => {
    if (localStorage.getItem("wgw.device.storagePolicy")) return;
    localStorage.setItem(
      "wgw.device.storagePolicy",
      JSON.stringify({ version: 1, profile: "own", modes: { chat: "lean" }, budgets: {} }),
    );
  });
  return context;
}

test.describe("chat in lean storage", () => {
  test.describe.configure({ timeout: 240_000 });

  test("a channel backfilled in the background reads whole once it is opened", async ({
    browser,
  }) => {
    const run = `lean${Date.now().toString(36)}`;
    const busy = await sharedChannel(`${run}-busy`);
    const other = await sharedChannel(`${run}-other`);
    await post(other, `${run} hello`);
    for (let n = 0; n < HISTORY; n++) await post(busy, `${run} m${n}`);

    const context = await leanContext(browser, TEAMMATE);
    try {
      const tab = (await context.newPage()) as Tab;
      tab.tag = "lean";
      tab.user = TEAMMATE;
      // Another channel is open: the busy one is a background read, one page.
      await openChannel(tab, other);
      await expect.poll(() => cachedCount(tab, busy), { timeout: 60_000 }).toBe(PAGE);
      await expect(tab.getByText(`${run} hello`, { exact: true }).first()).toBeVisible();

      // Opening it pages the older history in.
      await openChannel(tab, busy);
      await expect.poll(() => cachedCount(tab, busy), { timeout: 60_000 }).toBe(HISTORY);

      // Reload, go offline: the oldest message is still in the cache.
      await tab.reload();
      await expect(tab.getByRole("textbox").last()).toBeVisible({ timeout: 60_000 });
      // The API is unreachable (the shape of a service-worker offline reload).
      await blockReachabilityAndApi(tab);
      await tab.reload();
      await expect(tab.getByRole("textbox").last()).toBeVisible({ timeout: 60_000 });
      expect(await cachedCount(tab, busy)).toBe(HISTORY);
      // Scrolled to the top, the oldest message (past the first page) is on screen.
      const log = tab.locator('[role="log"]:visible').first();
      const oldest = log.getByText(`${run} m0`, { exact: true });
      await expect
        .poll(async () => {
          await log.evaluate((element) => {
            element.scrollTop = 0;
          });
          return oldest.isVisible();
        })
        .toBe(true);
    } finally {
      await context.close();
    }
  });
});
