import { expect, test, type BrowserContext } from "./helpers/live-test";
import { api, chatMessageId, openUser, OWNER, TEAMMATE, type Tab } from "./helpers/live-matrix";

/**
 * A device that signs in gets every channel's whole history, also when the
 * first pull goes wrong:
 *
 * - One failed history read (a 503 from a busy shared host) is pulled again
 *   with a backoff, without a reload. It used to leave the channel empty until
 *   a reload or a new message in that channel.
 * - A message posted while the first pull lists the history is not skipped.
 *   The token used to be read after the history pages, so it jumped past such
 *   a message for good; the live JMAP round could hide that, so this case
 *   blocks it and checks that the stored token still names the message.
 */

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

/** The channel's stored `/changes` token in the tab's offline cache. */
async function storedToken(tab: Tab, channelId: string): Promise<string | null> {
  return tab.evaluate(async (channel) => {
    const user = localStorage.getItem("wgw.offline.meet-chat.username");
    if (!user) return null;
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(`wgw-offline-${user.trim().toLowerCase()}`);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    if (![...db.objectStoreNames].includes("meta")) {
      db.close();
      return null;
    }
    const row = await new Promise<{ value?: string } | undefined>((resolve) => {
      const request = db.transaction("meta").objectStore("meta").get(`meet-chat:state:${channel}`);
      request.onsuccess = () => resolve(request.result as { value?: string } | undefined);
      request.onerror = () => resolve(undefined);
    });
    db.close();
    return row?.value ?? null;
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
      await context.route(
        `**/api/v1/chat/channels/${encodeURIComponent(channelId)}/messages*`,
        async (route) => {
          if (route.request().method() === "GET" && refused === 0) {
            refused += 1;
            await route.fulfill({ status: 503, body: "busy" });
            return;
          }
          await route.continue();
        },
      );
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

  test("a message posted while the first pull reads its token is not skipped", async ({
    browser,
  }) => {
    const run = `race${Date.now().toString(36)}`;
    const channelId = await sharedChannel(run, 10);
    const context = await openUser(browser, TEAMMATE);
    try {
      // The REST path alone: the live JMAP message round would pull the message for it.
      await context.route("**/api/v1/jmap", async (route) => {
        if (route.request().postData()?.includes('"ChatMessage/')) {
          await route.fulfill({ status: 503, body: "busy" });
          return;
        }
        await route.continue();
      });
      let lateId = "";
      // A message posted while the history pages load: after a token read
      // first, before one read last.
      await context.route(
        `**/api/v1/chat/channels/${encodeURIComponent(channelId)}/messages*`,
        async (route) => {
          const response = await route.fetch();
          if (!lateId && route.request().method() === "GET") {
            lateId = await post(channelId, `${run} late`);
          }
          await route.fulfill({ response });
        },
      );
      const tab = await openChannel(context, channelId);
      await expect.poll(() => lateId, { timeout: 30_000 }).not.toBe("");
      await expect
        .poll(() => storedToken(tab, channelId), {
          message: "the first pull stored the channel's token",
          timeout: 30_000,
        })
        .not.toBeNull();
      // The token the device resumes from must still name the late message, so
      // the next pull (push, reconnect, reload) brings it.
      const token = (await storedToken(tab, channelId))!;
      const next = await api(
        TEAMMATE,
        "GET",
        `/chat/messages/changes?channelId=${encodeURIComponent(channelId)}&since=${encodeURIComponent(token)}`,
      );
      expect(
        (next.json as { created: string[] }).created,
        "changes from the stored token",
      ).toContain(lateId);
    } finally {
      await context.close();
    }
  });

  test("the channel list shows before its history is pulled", async ({ browser }) => {
    const run = `list${Date.now().toString(36)}`;
    const channelId = await sharedChannel(run, 3);
    const context = await openUser(browser, TEAMMATE);
    try {
      // The REST path alone: the live JMAP message round would pull the history.
      await context.route("**/api/v1/jmap", async (route) => {
        if (route.request().postData()?.includes('"ChatMessage/')) {
          await route.fulfill({ status: 503, body: "busy" });
          return;
        }
        await route.continue();
      });
      let release!: () => void;
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      const hold = async (route: import("@playwright/test").Route) => {
        if (route.request().method() === "GET") await held;
        await route.continue();
      };
      await context.route("**/api/v1/chat/messages/changes*", hold);
      await context.route(
        `**/api/v1/chat/channels/${encodeURIComponent(channelId)}/messages*`,
        hold,
      );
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
      await expect(tab.getByText(`${run} m2`, { exact: true }).first()).toBeVisible({
        timeout: CATCH_UP_BOUND_MS * 3,
      });
    } finally {
      await context.close();
    }
  });

  test("the opened channel's history comes first, in the foreground, while others wait", async ({
    browser,
  }) => {
    const run = `first${Date.now().toString(36)}`;
    const channelA = await sharedChannel(`${run}a`, 5);
    const channelB = await sharedChannel(`${run}b`, 5);
    const target = await sharedChannel(run, 5);
    const context = await openUser(browser, TEAMMATE);
    try {
      // The REST path alone: the live JMAP message round would fill the cache.
      await context.route("**/api/v1/jmap", async (route) => {
        if (route.request().postData()?.includes('"ChatMessage/')) {
          await route.fulfill({ status: 503, body: "busy" });
          return;
        }
        await route.continue();
      });
      const held: (() => Promise<void>)[] = [];
      let release = false;
      const targetTraffic: (string | undefined)[] = [];
      await context.route("**/api/v1/chat/messages/changes*", async (route) => {
        const request = route.request();
        const channel = new URL(request.url()).searchParams.get("channelId");
        if (channel === target) {
          targetTraffic.push(request.headers()["x-wgw-traffic"]);
          await route.continue();
          return;
        }
        if (release) {
          await route.continue();
          return;
        }
        held.push(() => route.continue());
      });
      const tab = await openChannel(context, target);
      await expect(tab.getByText(`${run} m4`, { exact: true }).first()).toBeVisible({
        timeout: 30_000,
      });
      await expect
        .poll(() => missingIds(tab, target), { timeout: CATCH_UP_BOUND_MS, intervals: [500] })
        .toEqual([]);
      expect(held.length, "the other channels' reads are still held").toBeGreaterThan(0);
      expect(targetTraffic, "the opened channel's read is a foreground read").toContain(
        "foreground",
      );
      release = true;
      await Promise.all(held.splice(0).map((go) => go()));
      for (const id of [channelA, channelB]) {
        await expect
          .poll(() => missingIds(tab, id), { timeout: 30_000, intervals: [500] })
          .toEqual([]);
      }
    } finally {
      await context.close();
    }
  });
});
