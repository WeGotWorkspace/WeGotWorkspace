import { expect, test, type BrowserContext } from "./helpers/live-test";
import { api, chatMessageId, openUser, OWNER, TEAMMATE, type Tab } from "./helpers/live-matrix";

/**
 * A device that signs in gets every channel's whole history, also when the
 * first pull goes wrong:
 *
 * - One failed history read (a 503 from a busy shared host) is pulled again
 *   with a backoff, without a reload. It used to leave the channel empty until
 *   a reload or a new message in that channel.
 * - A message posted while the first pull lists the history is not skipped:
 *   the account cursor is taken before the history read (#3218), so the next
 *   round from it brings a message the history response did not have.
 *
 * Since #3218 the reads are JMAP: every channel's history window goes in one
 * request (`ChatMessage/query` + `ChatMessage/get` per channel), the opened
 * channel first.
 */

/** A JMAP request that reads chat history: it has a `ChatMessage/query`. */
function isHistoryRead(request: import("@playwright/test").Request): boolean {
  return (
    request.method() === "POST" &&
    new URL(request.url()).pathname.endsWith("/api/v1/jmap") &&
    (request.postData() ?? "").includes('"ChatMessage/query"')
  );
}

/** The channels a history read asks for, in call order. */
function historyChannels(request: import("@playwright/test").Request): string[] {
  const calls = (request.postDataJSON() as { methodCalls?: [string, Record<string, unknown>][] })
    .methodCalls;
  return (calls ?? [])
    .filter(([method]) => method === "ChatMessage/query")
    .map(([, args]) => (args.filter as { inChannel?: string } | undefined)?.inChannel ?? "");
}

const CATCH_UP_BOUND_MS = 10_000;

test.use({ storageState: { cookies: [], origins: [] }, actionTimeout: 15_000 });

async function sharedChannel(name: string, history: number): Promise<string> {
  const res = await api(OWNER, "POST", "/chat/channels", { name, kind: "channel" });
  if (res.status >= 300) throw new Error(`create channel ${res.status}`);
  const id = (res.json as { id: string }).id;
  const share = await api(OWNER, "PATCH", `/chat/channels/${encodeURIComponent(id)}`, {
    shareWith: { [TEAMMATE]: { mayRead: true, mayWrite: true, mayShare: false, mayDelete: false } },
  });
  if (share.status >= 300) throw new Error(`share channel ${share.status}`);
  for (let n = 0; n < history; n++) await post(id, `${name} m${n}`);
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

async function serverIds(channelId: string): Promise<string[]> {
  const res = await api(
    TEAMMATE,
    "GET",
    `/chat/channels/${encodeURIComponent(channelId)}/messages?limit=200`,
  );
  return (res.json as { list: { id: string }[] }).list.map((row) => row.id);
}

/** Message ids of one channel in the tab's offline cache. */
async function cachedIds(tab: Tab, channelId: string): Promise<string[]> {
  return tab.evaluate(async (channel) => {
    const user = localStorage.getItem("wgw.offline.meet-chat.username");
    if (!user) return [];
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(`wgw-offline-${user.trim().toLowerCase()}`);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    if (![...db.objectStoreNames].includes("meet_chat_messages")) {
      db.close();
      return [];
    }
    const rows = await new Promise<{ id: string; channelId: string }[]>((resolve) => {
      const request = db
        .transaction("meet_chat_messages")
        .objectStore("meet_chat_messages")
        .getAll();
      request.onsuccess = () => resolve(request.result as { id: string; channelId: string }[]);
      request.onerror = () => resolve([]);
    });
    db.close();
    return rows.filter((row) => row.channelId === channel).map((row) => row.id);
  }, channelId);
}

async function missingIds(tab: Tab, channelId: string): Promise<string[]> {
  const have = new Set(await cachedIds(tab, channelId));
  return (await serverIds(channelId)).filter((id) => !have.has(id));
}

async function openChannel(context: BrowserContext, channelId: string): Promise<Tab> {
  const tab = (await context.newPage()) as Tab;
  tab.tag = "fresh";
  tab.user = TEAMMATE;
  await tab.goto(`/meet/channels/${channelId}`);
  await expect(tab.getByRole("textbox").last()).toBeVisible({ timeout: 60_000 });
  return tab;
}

test.describe("meet chat history on a fresh device", () => {
  test.describe.configure({ timeout: 180_000 });

  test("a failed first history read is pulled again without a reload", async ({ browser }) => {
    const run = `catchup${Date.now().toString(36)}`;
    const channelId = await sharedChannel(run, 10);
    const context = await openUser(browser, TEAMMATE);
    try {
      let refused = 0;
      await context.route("**/api/v1/jmap", async (route) => {
        if (refused === 0 && isHistoryRead(route.request())) {
          refused += 1;
          await route.fulfill({ status: 503, body: "busy" });
          return;
        }
        await route.continue();
      });
      const opened = Date.now();
      const tab = await openChannel(context, channelId);
      await expect
        .poll(() => missingIds(tab, channelId), {
          message: "every message of the channel reached the cache",
          timeout: CATCH_UP_BOUND_MS,
          intervals: [500],
        })
        .toEqual([]);
      await expect(tab.getByText(`${run} m9`, { exact: true }).first()).toBeVisible();
      expect(refused, "the first history read was refused").toBe(1);
      console.log(`[meet-chat-history-catchup] history back after ${Date.now() - opened} ms`);
    } finally {
      await context.close();
    }
  });

  test("a message posted while the first pull reads the history is not skipped", async ({
    browser,
  }) => {
    const run = `race${Date.now().toString(36)}`;
    const channelId = await sharedChannel(run, 10);
    const context = await openUser(browser, TEAMMATE);
    try {
      let lateId = "";
      // The history answer is computed before the post, so only the account
      // cursor (taken before the history read) can bring the late message.
      await context.route("**/api/v1/jmap", async (route) => {
        if (!lateId && isHistoryRead(route.request())) {
          const response = await route.fetch();
          lateId = await post(channelId, `${run} late`);
          await route.fulfill({ response });
          return;
        }
        await route.continue();
      });
      const tab = await openChannel(context, channelId);
      await expect.poll(() => lateId, { timeout: 30_000 }).not.toBe("");
      await expect
        .poll(async () => (await cachedIds(tab, channelId)).includes(lateId), {
          message: "the late message reached the cache without a reload",
          timeout: 30_000,
          intervals: [500],
        })
        .toBe(true);
      await expect(tab.getByText(`${run} late`, { exact: true }).first()).toBeVisible();
    } finally {
      await context.close();
    }
  });

  test("the channel list shows before its history is pulled", async ({ browser }) => {
    const run = `list${Date.now().toString(36)}`;
    await sharedChannel(run, 3);
    const channelId = await sharedChannel(`${run}x`, 3);
    const context = await openUser(browser, TEAMMATE);
    try {
      let release!: () => void;
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      await context.route("**/api/v1/jmap", async (route) => {
        if (isHistoryRead(route.request())) await held;
        await route.continue();
      });
      const tab = (await context.newPage()) as Tab;
      tab.tag = "fresh";
      tab.user = TEAMMATE;
      try {
        await tab.goto(`/meet/channels/${channelId}`);
        // The history reads are still held: the channel list alone is on screen.
        await expect(tab.getByText(run, { exact: true }).first()).toBeVisible({ timeout: 30_000 });
        await expect(tab.getByRole("button", { name: /^(Meet|Join)$/ }).first()).toBeVisible();
      } finally {
        release();
      }
      await expect(tab.getByText(`${run}x m2`, { exact: true }).first()).toBeVisible({
        timeout: CATCH_UP_BOUND_MS * 3,
      });
    } finally {
      await context.close();
    }
  });

  test("every channel's history comes in one walk, the opened channel first", async ({
    browser,
  }) => {
    const run = `first${Date.now().toString(36)}`;
    const channelA = await sharedChannel(`${run}a`, 5);
    const channelB = await sharedChannel(`${run}b`, 5);
    const target = await sharedChannel(run, 5);
    const context = await openUser(browser, TEAMMATE);
    try {
      const reads: string[][] = [];
      context.on("request", (request) => {
        if (isHistoryRead(request)) reads.push(historyChannels(request));
      });
      const tab = await openChannel(context, target);
      await expect(tab.getByText(`${run} m4`, { exact: true }).first()).toBeVisible({
        timeout: 30_000,
      });
      for (const id of [target, channelA, channelB]) {
        await expect
          .poll(() => missingIds(tab, id), { timeout: CATCH_UP_BOUND_MS, intervals: [500] })
          .toEqual([]);
      }
      const first = reads[0] ?? [];
      expect(first[0], "the opened channel is the first call of the first history read").toBe(
        target,
      );
      // A request carries a fixed number of channels and the rest follow in id
      // order, so on a stack with many older channels A and B can land in a later
      // request of the same walk. meet-chat-read-requests asserts the request count.
      const again = reads.findIndex((r, i) => i > 0 && r.includes(target));
      const walk = again === -1 ? reads : reads.slice(0, again);
      expect(walk.flat(), "the other channels are read in the same walk").toEqual(
        expect.arrayContaining([channelA, channelB]),
      );
    } finally {
      await context.close();
    }
  });
});
