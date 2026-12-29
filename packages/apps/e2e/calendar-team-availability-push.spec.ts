import { expect, test } from "./helpers/live-test";
import { openCalendarWeek } from "./helpers/calendar-live";
import { api, openUser, OWNER, sleep, TEAMMATE } from "./helpers/live-matrix";
import { saveCalendarSetting } from "./helpers/calendar-settings-jmap";
import { adminAddTeamMember, adminCreateTeam, adminDeleteTeam } from "./helpers/admin-jmap";

/** A far-future week no other spec uses (the teammate shares one calendar across specs), so install seeds, the prefetch window and their events stay out of it. */
const WEEK = "2034-02-15";
/** The gap between pulls after a ring (`TEAM_AVAILABILITY_TICK_MS`). */
const TEAM_AVAILABILITY_TICK_MS = 60_000;
const TEAM = { slug: "e2e-availability-bell-team", displayName: "E2E availability bell" };

type JmapResponses = { methodResponses: [string, Record<string, unknown>][] };

async function jmap(user: string, using: string[], methodCalls: unknown[]) {
  const res = await api(user, "POST", "/jmap", {
    using: ["urn:ietf:params:jmap:core", ...using],
    methodCalls,
  });
  expect(res.status, `JMAP as ${user}`).toBe(200);
  return (res.json as JmapResponses).methodResponses;
}

/** The teammate's display name, as the sidebar shows it. */
async function teammateName(): Promise<string> {
  const [[, result]] = await jmap(
    OWNER,
    ["urn:wgw:jmap:availability"],
    [["TeamMember/get", { accountId: OWNER, ids: [TEAMMATE] }, "m"]],
  );
  const list = (result.list ?? []) as { id: string; name: string }[];
  const member = list.find((entry) => entry.id === TEAMMATE);
  expect(member, `${TEAMMATE} listed for ${OWNER}`).toBeTruthy();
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

async function destroyTeammateEvent(id: string): Promise<void> {
  await jmap(
    TEAMMATE,
    ["urn:ietf:params:jmap:calendars"],
    [["CalendarEvent/set", { accountId: TEAMMATE, destroy: [id] }, "d"]],
  );
}

/**
 * #2520: a colleague's new appointment reaches the owner's open Calendar on the push doorbell,
 * in a tab nobody touches, and the 60-second timer does not run while push is healthy.
 */
test.use({ storageState: { cookies: [], origins: [] } });

test("a colleague's new appointment shows up in an untouched Calendar tab on push", async ({
  browser,
}) => {
  test.setTimeout(180_000);
  const title = `e2e-bell-${Date.now()}`;
  await adminCreateTeam(OWNER, TEAM.slug, TEAM.displayName);
  for (const user of [OWNER, TEAMMATE]) {
    await adminAddTeamMember(OWNER, TEAM.slug, user);
  }
  await saveCalendarSetting("AvailabilitySettings", { enabled: true }, TEAMMATE);
  const context = await openUser(browser, OWNER);
  let eventId: string | null = null;
  try {
    const pushUp = context.waitForEvent("response", {
      predicate: (response) => /\/jmap\/events\//.test(response.url()) && response.status() === 200,
      timeout: 30_000,
    });
    const page = await context.newPage();
    const pulls: number[] = [];
    page.on("request", (request) => {
      if (request.method() === "POST" && /TeamMember\/get"/.test(request.postData() ?? "")) {
        pulls.push(Date.now());
      }
    });
    await openCalendarWeek(page, WEEK);
    await pushUp;
    const name = await teammateName();
    const busyBlocks = page.locator('event-card[data-overlay="availability"]');
    await page.getByRole("checkbox", { name: `Show ${name}'s availability` }).click();
    await expect(busyBlocks).toHaveCount(0);
    expect(pulls.length, "one TeamMember/get on load").toBeGreaterThanOrEqual(1);
    // Ticking subscribes the type for the first time; the first ring that follows is the
    // subscription's, not a write's. Let it land before the scenario starts.
    const beforeSubscriptionRing = pulls.length;
    await expect
      .poll(() => pulls.length, { timeout: 20_000 })
      .toBeGreaterThan(beforeSubscriptionRing);

    // Nobody touches the tab for longer than the gap: push is healthy, so no timer pulls.
    const settled = pulls.length;
    await sleep(TEAM_AVAILABILITY_TICK_MS + 10_000);
    expect(pulls.length, "no timer while push is healthy").toBe(settled);
    await expect(busyBlocks).toHaveCount(0);

    // The colleague writes; the block appears without any input, on exactly one more pull.
    const sentAt = Date.now();
    eventId = await createTeammateEvent(title);
    await expect(busyBlocks.first()).toBeVisible({ timeout: 25_000 });
    const seenAfter = Date.now() - sentAt;
    expect(seenAfter, "well inside the 60 s timer it replaces").toBeLessThan(25_000);
    expect(pulls.length, "one pull for the ring").toBe(settled + 1);
    console.log(`availability bell: block after ${seenAfter} ms, pulls ${pulls.length}`);
  } finally {
    if (eventId) await destroyTeammateEvent(eventId);
    await saveCalendarSetting("AvailabilitySettings", { enabled: false }, TEAMMATE);
    await adminDeleteTeam(OWNER, TEAM.slug);
    await context.close();
  }
});
