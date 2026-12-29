import { expect, test, type Page } from "./helpers/live-test";
import {
  dmChannel,
  postDm,
  pushConnected,
  signedInContext,
  tokenFor,
} from "./helpers/notifications-live";
import {
  inboxRows,
  isInboxRead,
  localAckIds,
  readAckIds,
  readEverything,
} from "./helpers/notifications-jmap";

/**
 * The bell runs on JMAP only (urn:wgw:jmap:notifications): a mention reaches
 * the bell of both tabs on push, "Mark all as read" in one tab clears the
 * other tab through the pushed `Notification` state (no reload), a reload
 * keeps it clear, and no tab calls the deprecated REST `/notifications` routes.
 *
 * Bound: 8 s, inside the 15 s poll; while push is connected the fallback poll
 * is off, so a pass proves the push path.
 */

const PUSH_BOUND_MS = 8_000;

/** The deprecated REST inbox routes; the push subscription routes are not inbox sync. */
const REST_INBOX = /\/api\/v1\/notifications(\?|$|\/ack$|\/local-ack$|\/[^/]+\/(ack|local-ack)$)/;

test.use({ storageState: { cookies: [], origins: [] } });

const bell = (page: Page) => page.locator(".notification-inbox-tray__trigger");
const popover = (page: Page) => page.locator(".notification-inbox-tray__popover");

test("a mention arrives on push in both tabs and mark-all-read syncs to the other tab", async ({
  browser,
}) => {
  const adminToken = await tokenFor("admin");
  const memberToken = await tokenFor("member");
  const context = await signedInContext(browser, memberToken);
  try {
    const channelId = await dmChannel(context, adminToken, "member");
    await readEverything(context.request, memberToken);

    const tabA = await context.newPage();
    const tabB = await context.newPage();
    const rest: string[] = [];
    const reads = new Map<Page, number>();
    const readAcks: string[][] = [];
    const localAcks: string[][] = [];
    for (const tab of [tabA, tabB]) {
      reads.set(tab, 0);
      tab.on("request", (request) => {
        if (REST_INBOX.test(request.url())) rest.push(`${request.method()} ${request.url()}`);
        if (isInboxRead(request)) reads.set(tab, (reads.get(tab) ?? 0) + 1);
        const read = readAckIds(request);
        if (read) readAcks.push(read);
        const shown = localAckIds(request);
        if (shown) localAcks.push(shown);
      });
    }
    await Promise.all([pushConnected(context), tabA.goto("/notes")]);
    await tabB.goto("/drive");
    await expect(bell(tabA)).toBeVisible();
    await expect(bell(tabB)).toBeVisible();
    await expect(bell(tabA)).not.toHaveAttribute("data-count");

    // A mention arrives: both bells count it, on push.
    const text = `jmap inbox ${Date.now()}`;
    const sentAt = Date.now();
    await postDm(context, adminToken, channelId, text, ["member"]);
    await Promise.all([
      expect(bell(tabA)).toHaveAttribute("data-count", "1", { timeout: PUSH_BOUND_MS }),
      expect(bell(tabB)).toHaveAttribute("data-count", "1", { timeout: PUSH_BOUND_MS }),
    ]);
    const arrival = Date.now() - sentAt;
    const [row] = await inboxRows(context.request, memberToken, { unread: true });
    expect(row?.action).toBe("mentioned");
    // A visible window showed it: one local-ack for the browser, with that row.
    await expect.poll(() => localAcks.flat(), { timeout: 5_000 }).toContain(row!.id);

    // Mark all as read in tab A; tab B clears without a reload.
    await bell(tabA).click();
    await expect(popover(tabA).getByText(text, { exact: false })).toBeVisible();
    const readsBefore = reads.get(tabB) ?? 0;
    const clickedAt = Date.now();
    await popover(tabA).getByRole("button", { name: "Mark all as read" }).click();
    await expect(bell(tabA)).not.toHaveAttribute("data-count");
    await expect(bell(tabB)).not.toHaveAttribute("data-count", { timeout: PUSH_BOUND_MS });
    const synced = Date.now() - clickedAt;
    expect(readAcks).toEqual([[row!.id]]);
    // Tab B learned it from the pushed state, through a read (its own or the stream tab's share).
    expect((reads.get(tabA) ?? 0) + (reads.get(tabB) ?? 0)).toBeGreaterThan(readsBefore);

    await tabB.reload();
    await expect(bell(tabB)).toBeVisible();
    await expect(bell(tabB)).not.toHaveAttribute("data-count");
    expect(await inboxRows(context.request, memberToken, { unread: true })).toEqual([]);

    expect(rest, "REST inbox requests").toEqual([]);
    test.info().annotations.push({
      type: "latency",
      description: `arrival ${arrival} ms, read sync ${synced} ms`,
    });
    console.log(
      `[inbox-jmap] mention → both bells ${arrival} ms; mark read → other tab ${synced} ms`,
    );
  } finally {
    await context.close();
  }
});
