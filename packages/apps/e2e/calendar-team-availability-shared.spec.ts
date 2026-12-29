// Team availability on a shared device (#2642). Until "Whose device is this?" is answered the
// availability cache lives in memory, and the "Shared device" answer wipes that memory while the
// Calendar is open. Busy blocks fetched after the answer must still paint, and none reach the disk.
import { expect, test } from "./helpers/live-test";
import type { Page } from "./helpers/live-test";
import { api, OWNER, passwordFor, TEAMMATE } from "./helpers/live-matrix";
import { saveCalendarSetting } from "./helpers/calendar-settings-jmap";
import {
  adminAddTeamMember,
  adminCreateTeam,
  adminCreateUser,
  adminDeleteTeam,
  ensureAdmin,
} from "./helpers/admin-jmap";

/** A far-future week, so install seeds and the prefetch window stay out of it. */
const WEEK = "2033-02-16";
const TEAM = { slug: "e2e-availability-shared", displayName: "E2E availability shared" };
const ASK = "wgw.dev.askDeviceProfile";

type JmapResponses = { methodResponses: [string, Record<string, unknown>][] };

async function jmap(user: string, using: string[], methodCalls: unknown[]) {
  const res = await api(user, "POST", "/jmap", {
    using: ["urn:ietf:params:jmap:core", ...using],
    methodCalls,
  });
  expect(res.status, `JMAP as ${user}`).toBe(200);
  return (res.json as JmapResponses).methodResponses;
}

async function makeUser(prefix: string): Promise<string> {
  const username = `${prefix}-${Date.now().toString(36)}`;
  const created = await adminCreateUser(OWNER, {
    username,
    password: passwordFor(username),
    displayName: username,
    email: `${username}@example.test`,
  });
  ensureAdmin(created, "create user");
  return username;
}

async function teammateName(viewer: string): Promise<string> {
  const [[, result]] = await jmap(
    viewer,
    ["urn:wgw:jmap:availability"],
    [["TeamMember/get", { accountId: viewer, ids: [TEAMMATE] }, "m"]],
  );
  const member = ((result.list ?? []) as { id: string; name: string }[]).find(
    (entry) => entry.id === TEAMMATE,
  );
  expect(member, `${TEAMMATE} listed for ${viewer}`).toBeTruthy();
  return member!.name;
}

async function createTeammateEvent(title: string): Promise<string> {
  const [[, calendars]] = await jmap(
    TEAMMATE,
    ["urn:ietf:params:jmap:calendars"],
    [["Calendar/get", { accountId: TEAMMATE, ids: null }, "c"]],
  );
  const list = (calendars.list ?? []) as { id: string; isDefault?: boolean }[];
  const calendar = list.find((entry) => entry.isDefault) ?? list[0];
  expect(calendar, `${TEAMMATE} has a calendar`).toBeTruthy();
  const [[, set]] = await jmap(
    TEAMMATE,
    ["urn:ietf:params:jmap:calendars"],
    [
      [
        "CalendarEvent/set",
        {
          accountId: TEAMMATE,
          create: {
            e1: {
              "@type": "Event",
              calendarIds: { [calendar!.id]: true },
              title,
              start: `${WEEK}T10:00:00`,
              duration: "PT1H",
              timeZone: "Europe/Amsterdam",
            },
          },
        },
        "s",
      ],
    ],
  );
  const created = (set.created ?? {}) as Record<string, { id: string }>;
  expect(created.e1, `event created: ${JSON.stringify(set)}`).toBeTruthy();
  return created.e1!.id;
}

/** Rows in every on-disk `calendars_availability` store of this origin. */
async function availabilityRowsOnDisk(page: Page): Promise<number> {
  return page.evaluate(async () => {
    let total = 0;
    for (const info of await indexedDB.databases()) {
      if (!info.name) continue;
      const db = await new Promise<IDBDatabase | null>((resolve) => {
        const request = indexedDB.open(info.name as string);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => resolve(null);
        request.onblocked = () => resolve(null);
      });
      if (!db) continue;
      try {
        if (!db.objectStoreNames.contains("calendars_availability")) continue;
        total += await new Promise<number>((resolve) => {
          const request = db
            .transaction("calendars_availability", "readonly")
            .objectStore("calendars_availability")
            .count();
          request.onsuccess = () => resolve(request.result);
          request.onerror = () => resolve(0);
        });
      } finally {
        db.close();
      }
    }
    return total;
  });
}

test.describe("Calendar team availability on a shared device (live app)", () => {
  test.describe.configure({ timeout: 180_000 });

  test("busy blocks paint after the Shared device answer, and none are kept on disk", async ({
    browser,
  }) => {
    const viewer = await makeUser("e2e-tas");
    await adminCreateTeam(OWNER, TEAM.slug, TEAM.displayName);
    for (const user of [viewer, TEAMMATE]) {
      await adminAddTeamMember(OWNER, TEAM.slug, user);
    }
    await saveCalendarSetting("AvailabilitySettings", { enabled: true }, TEAMMATE);
    const eventId = await createTeammateEvent(`e2e-busy-${Date.now()}`);
    const context = await browser.newContext({ storageState: { cookies: [], origins: [] } });
    await context.addInitScript((key) => localStorage.setItem(key, "1"), ASK);

    try {
      const name = await teammateName(viewer);
      const page = await context.newPage();
      await page.goto("/login");
      await page.getByLabel("Username").fill(viewer);
      await page.locator("#password").fill(passwordFor(viewer));
      await page.getByRole("button", { name: "Sign in" }).click();
      await expect(page.locator("#password")).toHaveCount(0, { timeout: 30_000 });
      await page.goto(`/calendar/week/${WEEK}`);
      await expect(page.locator(".calendar-workspace")).toBeVisible({ timeout: 30_000 });

      // The team list arrives while the question is open: it is cached in memory only.
      const row = page.getByRole("checkbox", { name: `Show ${name}'s availability` });
      // The question is modal, so the row is hidden from the accessibility tree until it closes.
      await expect(
        page.getByRole("checkbox", { name: `Show ${name}'s availability`, includeHidden: true }),
      ).toBeAttached({ timeout: 30_000 });
      const question = page.getByRole("alertdialog").filter({ hasText: "Whose device is this?" });
      await expect(question).toBeVisible({ timeout: 30_000 });
      await question.getByRole("button", { name: "Shared device" }).click();
      await expect(question).toHaveCount(0, { timeout: 30_000 });
      await expect
        .poll(() => page.evaluate(() => localStorage.getItem("wgw.device.storagePolicy")))
        .toContain('"shared"');

      // Tick after the answer wiped the memory cache: the fetched week still paints.
      const busyBlocks = page.locator('event-card[data-overlay="availability"]');
      await row.click();
      await expect(busyBlocks.first()).toBeVisible({ timeout: 20_000 });
      await expect(busyBlocks.first()).toContainText("Busy");

      // A reload on the shared device fetches again and paints again.
      await page.reload();
      await expect(busyBlocks.first()).toBeVisible({ timeout: 30_000 });
      expect(await availabilityRowsOnDisk(page)).toBe(0);
    } finally {
      await context.close();
      await jmap(
        TEAMMATE,
        ["urn:ietf:params:jmap:calendars"],
        [["CalendarEvent/set", { accountId: TEAMMATE, destroy: [eventId] }, "d"]],
      );
      await saveCalendarSetting("AvailabilitySettings", { enabled: false }, TEAMMATE);
      await adminDeleteTeam(OWNER, TEAM.slug);
    }
  });
});
