// A teammate's time off work is shaded on the Team availability grid (#2933 follow-up).
//
// The teammate sets working hours (weekdays 09:00–17:00 UTC) and shares availability. The owner
// ticks them in Calendar: their evenings and the whole weekend get a hatch in their colour behind
// the grid, weekdays keep their working day open. Ticking their own row adds no hatch of the
// owner's own. Unticking takes the hatch away again.
import { expect, test, type Page } from "./helpers/live-test";
import { openCalendarWeek } from "./helpers/calendar-live";
import { api, openUser, OWNER, passwordFor } from "./helpers/live-matrix";
import {
  adminAddTeamMember,
  adminCreateTeam,
  adminCreateUser,
  adminDeleteTeam,
  adminDeleteUser,
  describeAdmin,
} from "./helpers/admin-jmap";

/** A far-future Wednesday no other spec uses, so the week holds no events of its own. */
const WEEK = "2035-03-14";
const TEAM = { slug: "e2e-availability-off-hours", displayName: "E2E off-hours" };

async function makeTeammate(): Promise<string> {
  const username = `offhours-${Date.now().toString(36)}`;
  const created = await adminCreateUser(OWNER, {
    username,
    password: passwordFor(username),
    displayName: username,
    email: `${username}@example.test`,
  });
  expect(created.ok, `create user ${describeAdmin(created)}`).toBe(true);
  return username;
}

type Slice = { from: number; to: number };

/** Each day column's backdrop slices on the timed grid, as percentages of the day. */
async function slicesPerDay(page: Page): Promise<Slice[][]> {
  return page.locator("time-line.timeline-timed").evaluate((timeline) =>
    [...(timeline.shadowRoot?.querySelectorAll<HTMLElement>(".cell") ?? [])].map((cell) =>
      [...cell.querySelectorAll<HTMLElement>(".backdrop")].map((backdrop) => ({
        from: Number.parseFloat(backdrop.style.getPropertyValue("--__backdrop-from")),
        to: Number.parseFloat(backdrop.style.getPropertyValue("--__backdrop-to")),
      })),
    ),
  );
}

const covered = (slices: Slice[]) => slices.reduce((sum, { from, to }) => sum + (to - from), 0);

test.use({ storageState: { cookies: [], origins: [] } });

test("a teammate's evenings and weekend are shaded while they are ticked", async ({ browser }) => {
  test.setTimeout(120_000);
  const teammate = await makeTeammate();
  await adminCreateTeam(OWNER, TEAM.slug, TEAM.displayName);
  for (const user of [OWNER, teammate]) {
    await adminAddTeamMember(OWNER, TEAM.slug, user);
  }
  expect((await api(teammate, "PUT", "/calendars/availability", { enabled: true })).status).toBe(
    200,
  );
  const hours = {
    enabled: true,
    timeZone: "UTC",
    days: [1, 2, 3, 4, 5].map((day) => ({ day, start: "09:00", end: "17:00" })),
  };
  expect((await api(teammate, "PUT", "/calendars/working-hours", hours)).status).toBe(200);
  // The owner shares too (their own row only exists while they do) with evening-only hours, so
  // their hatch, if drawn, would differ from the teammate's on every day.
  const ownerBefore = {
    availability: (await api(OWNER, "GET", "/calendars/availability")).json,
    hours: (await api(OWNER, "GET", "/calendars/working-hours")).json,
  };
  expect((await api(OWNER, "PUT", "/calendars/availability", { enabled: true })).status).toBe(200);
  const ownerHours = {
    ...hours,
    days: [1, 2, 3, 4, 5].map((day) => ({ day, start: "18:00", end: "20:00" })),
  };
  expect((await api(OWNER, "PUT", "/calendars/working-hours", ownerHours)).status).toBe(200);

  const context = await openUser(browser, OWNER);
  try {
    const page = await context.newPage();
    await openCalendarWeek(page, WEEK);
    await expect.poll(() => slicesPerDay(page).then((days) => days.flat().length)).toBe(0);

    await page.getByRole("checkbox", { name: `Show ${teammate}'s availability` }).click();
    await expect
      .poll(() => slicesPerDay(page).then((days) => days.flat().length))
      .toBeGreaterThan(0);

    const days = await slicesPerDay(page);
    expect(days).toHaveLength(7);
    // Eight working hours a weekday stay open (a third of the day) for a viewer between UTC−9 and UTC+7.
    const weekdayOpen = days.map((slices) => 100 - covered(slices));
    expect(weekdayOpen.filter((open) => Math.abs(open - 100 / 3) < 0.5)).toHaveLength(5);
    // The other two columns are the weekend: off all day.
    expect(weekdayOpen.filter((open) => open < 0.5)).toHaveLength(2);

    // Ticking your own row never shades your own grid: the slices stay exactly the teammate's.
    await page.getByRole("checkbox", { name: "Show your own availability" }).click();
    await expect(page.getByRole("checkbox", { name: "Hide your own availability" })).toBeVisible();
    expect(await slicesPerDay(page)).toEqual(days);

    await page.getByRole("checkbox", { name: `Hide ${teammate}'s availability` }).click();
    await expect.poll(() => slicesPerDay(page).then((days) => days.flat().length)).toBe(0);
  } finally {
    await api(OWNER, "PUT", "/calendars/working-hours", ownerBefore.hours);
    await api(OWNER, "PUT", "/calendars/availability", ownerBefore.availability);
    await adminDeleteTeam(OWNER, TEAM.slug);
    await adminDeleteUser(OWNER, teammate);
    await context.close();
  }
});
