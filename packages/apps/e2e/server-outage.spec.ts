// A server outage is handled like being offline (live app and API, #3194).
//
// The device stays online the whole time (`navigator.onLine` is true). Only the
// server is gone, in the two shapes a real outage takes:
// - "host 503": the host or proxy is up but the app behind it is down, so every API
//   request gets a 503 HTML page (PHP or the database down, shared hosting).
// - "refused": nothing answers at all, so every API request fails at the network.
// Each case reads from the device copy, queues a change, survives a reload while the
// server is still down, and lands the change once the server is back.
import { expect, test, type BrowserContext, type Page } from "./helpers/live-test";
import {
  countCalendarEventsByTitleViaApi,
  createOfflineWeekEvent,
  deleteCalendarEventsByTitleViaApi,
  eventCardByTitle,
  openCalendarWeek,
} from "./helpers/calendar-live";
import {
  appendToActiveNoteBody,
  expectPendingDotVisible,
  noteTokenOnServer,
  openFirstNote,
  prepareNotesForOfflineSync,
  waitForNotesListReady,
} from "./helpers/notes-live";
import {
  cleanUpCase,
  createList,
  createTask,
  openTasksTab,
  openUser,
  OWNER,
  serverTask,
  tabCache,
  waitForTasks,
} from "./helpers/tasks-matrix";

type Outage = "host 503" | "refused";

const API_REQUEST = /\/api\/v1\//;

/** Take the server down for this browser context; the device stays online. */
async function takeServerDown(context: BrowserContext, outage: Outage): Promise<void> {
  await context.route(API_REQUEST, (route) =>
    outage === "refused"
      ? route.abort("connectionrefused")
      : route.fulfill({
          status: 503,
          contentType: "text/html",
          body: "<html><body><h1>503 Service Unavailable</h1></body></html>",
        }),
  );
}

async function bringServerBack(context: BrowserContext, page: Page): Promise<void> {
  await context.unroute(API_REQUEST);
  // A focused tab probes again at once instead of waiting out the backoff.
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
}

/**
 * The account marker says the server, not the device, is the problem. While the push
 * stream is healthy it decides, after two failed rounds with backoff: up to a minute.
 * Reads and writes fall back at once, before the marker turns.
 */
async function expectServerUnreachable(page: Page): Promise<void> {
  await expect(page.locator('[data-connectivity="offline"]')).toBeVisible({ timeout: 60_000 });
  await expect(page.getByRole("img", { name: /server unreachable/i }).first()).toBeVisible();
}

async function expectBackOnline(page: Page): Promise<void> {
  await expect(page.locator('[data-connectivity="online"]')).toBeVisible({ timeout: 60_000 });
}

function caseId(): string {
  return Array.from({ length: 6 }, () =>
    String.fromCharCode(97 + Math.floor(Math.random() * 26)),
  ).join("");
}

for (const outage of ["host 503", "refused"] as const) {
  test(`Tasks: a rename during a server outage (${outage}) survives a reload and lands`, async ({
    browser,
  }) => {
    test.setTimeout(180_000);
    const id = caseId();
    const title = `T ${id}`;
    const renamed = `T ${id} renamed`;
    const events: string[] = [];
    const context = await openUser(browser, OWNER);
    try {
      const listId = await createList(`L ${id}`);
      const task = await createTask(listId, title);
      const tab = await openTasksTab(context, "A", events);
      await tab.goto(`/tasks/lists/${encodeURIComponent(listId)}`);
      await waitForTasks(tab);
      await expect(tab.locator(".list-item__title").getByText(title, { exact: true })).toBeVisible({
        timeout: 30_000,
      });

      await takeServerDown(context, outage);
      await expectServerUnreachable(tab);

      await tab
        .locator(".tasks-list-row")
        .filter({ has: tab.locator(".list-item__title").getByText(title, { exact: true }) })
        .locator(".list-item__button")
        .click();
      const name = tab.locator(".tasks-detail-view").getByRole("textbox", { name: "Task name" });
      await expect(name).toHaveValue(title);
      await name.fill(renamed);
      await name.press("Enter");
      await expect
        .poll(async () => (await tabCache(tab, id)).outbox, { message: "the rename is queued" })
        .toEqual(expect.arrayContaining([expect.stringMatching(/^update/)]));
      expect((await serverTask(task.id))?.title, "not on the server yet").toBe(title);

      // A reload while the server is still down: the list comes from the device.
      await tab.reload();
      await waitForTasks(tab);
      await expect(
        tab.locator(".list-item__title").getByText(renamed, { exact: true }),
      ).toBeVisible({ timeout: 30_000 });
      await expectServerUnreachable(tab);

      await bringServerBack(context, tab);
      await expectBackOnline(tab);
      await expect
        .poll(async () => (await serverTask(task.id))?.title, { timeout: 60_000 })
        .toBe(renamed);
      await expect
        .poll(async () => (await tabCache(tab, id)).outbox, { timeout: 30_000 })
        .toEqual([]);
      expect(events.filter((event) => /page error/.test(event))).toEqual([]);
    } finally {
      await context.close().catch(() => undefined);
      await cleanUpCase(id).catch(() => undefined);
    }
  });
}

test("Notes: an edit during a host 503 survives a reload and lands", async ({ page }) => {
  test.setTimeout(180_000);
  const token = `e2e-outage-${Date.now()}`;

  await prepareNotesForOfflineSync(page);
  await openFirstNote(page);

  await takeServerDown(page.context(), "host 503");
  await expectServerUnreachable(page);
  await appendToActiveNoteBody(page, token);
  await expectPendingDotVisible(page);

  await page.reload();
  await waitForNotesListReady(page);
  await expectServerUnreachable(page);
  await expectPendingDotVisible(page);

  await bringServerBack(page.context(), page);
  await expectBackOnline(page);
  await expect.poll(() => noteTokenOnServer(page, token), { timeout: 60_000 }).toBe(true);
});

test("Calendar: an event created during a host 503 survives a reload and lands", async ({
  page,
}) => {
  test.setTimeout(180_000);
  const title = `e2e-outage-${Date.now()}`;
  try {
    // The test week lies outside the cached window, so its read goes out during the outage too.
    await openCalendarWeek(page);
    await takeServerDown(page.context(), "host 503");
    await expectServerUnreachable(page);

    await createOfflineWeekEvent(page, title);
    await expect(await eventCardByTitle(page, title)).toBeVisible({ timeout: 15_000 });
    expect(await countCalendarEventsByTitleViaApi(title), "not on the server yet").toBe(0);

    await page.reload();
    await expect(page.locator(".calendar-workspace")).toBeVisible({ timeout: 30_000 });
    await expect(await eventCardByTitle(page, title)).toBeVisible({ timeout: 30_000 });
    await expectServerUnreachable(page);

    await bringServerBack(page.context(), page);
    await expectBackOnline(page);
    await expect.poll(() => countCalendarEventsByTitleViaApi(title), { timeout: 60_000 }).toBe(1);
  } finally {
    await deleteCalendarEventsByTitleViaApi(title).catch(() => 0);
  }
});
