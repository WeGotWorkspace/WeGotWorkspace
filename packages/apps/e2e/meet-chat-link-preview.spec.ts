// Meet chat link previews (#2492, live app): a pasted outside link shows a card in the
// composer, rides the send as `previewIds` (direct and through the offline outbox), and a
// second reader sees the inline title link and the card. The server refuses private
// addresses, so the preview is issued by an e2e artisan command and `POST /link-previews`
// answers with it.
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "./helpers/live-test";
import { blockReachabilityAndApi, restoreNetwork } from "./helpers/notes-live";
import { api, openUser, OWNER, setTabOffline, TEAMMATE, type Tab } from "./helpers/live-matrix";

test.use({ actionTimeout: 15_000, storageState: { cookies: [], origins: [] } });

const apiPackage = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../api");

type Issued = { id: string; url: string; title: string; siteName: string };

function run(): string {
  return `ci${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`;
}

/** Issues one preview to the e2e user without an outside fetch. */
function issuePreview(url: string): Issued {
  const out = execFileSync("php", ["artisan", "wgw:e2e-link-preview", OWNER, url], {
    cwd: apiPackage,
    encoding: "utf8",
  });
  return JSON.parse(out.trim().split("\n").at(-1) ?? "") as Issued;
}

async function createSharedChannel(name: string): Promise<string> {
  const created = await api(OWNER, "POST", "/chat/channels", { name, kind: "channel" });
  const id = (created.json as { id: string }).id;
  await api(OWNER, "PATCH", `/chat/channels/${encodeURIComponent(id)}`, {
    shareWith: {
      [TEAMMATE]: { mayRead: true, mayWrite: true, mayShare: false, mayDelete: false },
    },
  });
  return id;
}

async function openChannel(
  context: Awaited<ReturnType<typeof openUser>>,
  user: string,
  channelId: string,
  tag: string,
): Promise<Tab> {
  const tab = (await context.newPage()) as Tab;
  tab.tag = tag;
  tab.user = user;
  await tab.goto(`/meet/channels/${channelId}`);
  await expect(tab.getByRole("textbox").last()).toBeVisible({ timeout: 60_000 });
  return tab;
}

/** Answers the composer's preview request with the seeded preview, so its id is real. */
async function answerPreviewRequests(tab: Tab, preview: Issued): Promise<void> {
  await tab.route("**/link-previews", (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(preview),
    });
  });
}

/** Pastes text into the composer the way a clipboard paste does. */
async function paste(tab: Tab, text: string): Promise<void> {
  const box = tab.getByRole("textbox").last();
  await box.click();
  await box.evaluate((el, value) => {
    const data = new DataTransfer();
    data.setData("text/plain", value);
    el.dispatchEvent(
      new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }),
    );
  }, text);
}

/** The card under the message that starts with `lead`: the real title and the real domain. */
async function expectMessageCard(tab: Tab, preview: Issued, lead: string): Promise<void> {
  const card = tab
    .locator(".chat-message__main", { hasText: lead })
    .locator(".chat-link-preview--external")
    .first();
  await expect(card).toBeVisible({ timeout: 60_000 });
  await expect(card).toContainText(preview.title);
  await expect(card.locator(".chat-link-preview__domain")).toHaveText(new URL(preview.url).host);
}

/** The composer's card, before the send. */
async function expectComposerCard(tab: Tab, preview: Issued): Promise<void> {
  const card = tab.locator(".chat-link-preview--external[data-removable=true]");
  await expect(card).toHaveCount(1, { timeout: 30_000 });
  await expect(card).toContainText(preview.title);
  await expect(card.locator(".chat-link-preview__domain")).toHaveText(new URL(preview.url).host);
}

test.describe("meet chat link previews", () => {
  test.describe.configure({ timeout: 240_000 });

  test("paste, send · a second tab shows the card · an offline send keeps it through a reload", async ({
    browser,
  }) => {
    const id = run();
    const url = `https://e2e-${id}.example.org/article`;
    const channelId = await createSharedChannel(`${id} link previews`);
    const ownerContext = await openUser(browser, OWNER);
    const mateContext = await openUser(browser, TEAMMATE);
    try {
      const tabA = await openChannel(ownerContext, OWNER, channelId, "A");
      const tabB = await openChannel(mateContext, TEAMMATE, channelId, "B");

      const first = issuePreview(url);
      await answerPreviewRequests(tabA, first);
      await paste(tabA, `look ${url}`);
      await expectComposerCard(tabA, first);
      await tabA.getByRole("button", { name: "Send", exact: true }).click();

      await expectMessageCard(tabB, first, "look");
      await expect(
        tabB.locator(".chat-inline-link__title", { hasText: first.title }).first(),
      ).toBeVisible({ timeout: 60_000 });

      // Offline: the send is queued with its preview id, and survives a reload.
      const second = issuePreview(url);
      await answerPreviewRequests(tabA, second);
      await paste(tabA, `again ${url}`);
      await expectComposerCard(tabA, second);
      await setTabOffline(tabA, true);
      await tabA.getByRole("button", { name: "Send", exact: true }).click();
      await expect(tabA.locator("article [data-sync-state=pending]").first()).toBeVisible();

      // Reload still offline: the shell loads, the API stays unreachable.
      await blockReachabilityAndApi(tabA);
      await setTabOffline(tabA, false);
      await tabA.reload();
      await expect(tabA.getByRole("textbox").last()).toBeVisible({ timeout: 60_000 });
      await expect(tabA.locator("article [data-sync-state=pending]").first()).toBeVisible({
        timeout: 30_000,
      });

      await restoreNetwork(tabA);
      await tabA.evaluate(() => window.dispatchEvent(new Event("online")));
      await expect(tabA.locator("article [data-sync-state=pending]")).toHaveCount(0, {
        timeout: 60_000,
      });
      await expectMessageCard(tabA, second, "again");
      await expectMessageCard(tabB, second, "again");
    } finally {
      await ownerContext.close();
      await mateContext.close();
      await api(OWNER, "DELETE", `/chat/channels/${encodeURIComponent(channelId)}`).catch(
        () => undefined,
      );
    }
  });
});
