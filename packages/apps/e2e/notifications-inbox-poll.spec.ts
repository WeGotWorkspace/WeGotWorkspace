import { expect, test, type Page, type Request } from "./helpers/live-test";
import {
  dmChannel,
  postDm,
  pushConnected,
  signedInContext,
  tokenFor,
} from "./helpers/notifications-live";

/**
 * #2252, #2582: with push connected no tab polls the inbox (the `Notification`
 * state is the doorbell) and both still show the same rows in their bell.
 * With push down, both tabs poll every 15 s again.
 */

const QUIET_WINDOW_MS = 35_000;
const POLL_MS = 15_000;

test.use({ storageState: { cookies: [], origins: [] } });
test.setTimeout(180_000);

test("with push up no tab polls the inbox; with push down both do", async ({ browser }) => {
  const adminToken = await tokenFor("admin");
  const memberToken = await tokenFor("member");
  const context = await signedInContext(browser, adminToken);

  try {
    const channelId = await dmChannel(context, memberToken, "admin");
    const text = `inbox poll ${Date.now()}`;
    await postDm(context, memberToken, channelId, text);

    const tabA = await context.newPage();
    const tabB = await context.newPage();
    const gets = new Map<Page, number>([
      [tabA, 0],
      [tabB, 0],
    ]);
    const isInboxGet = (request: Request) =>
      request.method() === "GET" &&
      /\/api\/v1\/notifications$/.test(new URL(request.url()).pathname) &&
      new URL(request.url()).searchParams.has("unread");
    for (const page of [tabA, tabB]) {
      page.on("request", (request) => {
        if (isInboxGet(request)) gets.set(page, (gets.get(page) ?? 0) + 1);
      });
    }
    let streamTab: Page | null = null;
    for (const page of [tabA, tabB]) {
      page.on("request", (request) => {
        if (/\/jmap\/events\//.test(request.url())) streamTab = page;
      });
    }

    await Promise.all([pushConnected(context), tabA.goto("/notes")]);
    await tabB.goto("/notes");
    for (const page of [tabA, tabB]) {
      await page.locator(".notification-inbox-tray__trigger").click();
      await expect(
        page.locator(".notification-inbox-tray__popover").getByText(text, { exact: false }),
      ).toBeVisible();
    }
    const leader = streamTab as Page | null;
    if (!leader) throw new Error("No tab sent a push request.");

    // Let each tab's first load finish, then count over a window longer than two 15 s polls.
    await leader.waitForTimeout(3_000);
    gets.set(tabA, 0);
    gets.set(tabB, 0);
    await leader.waitForTimeout(QUIET_WINDOW_MS);
    expect(gets.get(tabA), "inbox GETs of tab A").toBe(0);
    expect(gets.get(tabB), "inbox GETs of tab B").toBe(0);

    // Push down: new stream requests fail, so every tab polls on the short interval.
    await context.route(/\/jmap\/events\//, (route) => route.abort());
    await Promise.all([tabA.reload(), tabB.reload()]);
    await leader.waitForTimeout(3_000);
    gets.set(tabA, 0);
    gets.set(tabB, 0);
    await expect
      .poll(() => gets.get(tabA), { timeout: POLL_MS + 10_000 })
      .toBeGreaterThanOrEqual(1);
    await expect
      .poll(() => gets.get(tabB), { timeout: POLL_MS + 10_000 })
      .toBeGreaterThanOrEqual(1);
  } finally {
    await context.close();
  }
});
