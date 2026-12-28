// Working hours across two tabs, a reload and offline (#2933).
//
// The card saves itself to the server. Tab A changes it; tab B, open on Settings → Calendar,
// re-reads without a reload (BroadcastChannel). A reload reads the same state back from the
// server. A change while offline shows an error toast and stores nothing.
import { expect, test, type Page } from "./helpers/live-test";
import { api, openUser, OWNER, setTabOffline, type Tab } from "./helpers/live-matrix";

type WorkingHours = {
  enabled: boolean;
  timeZone: string | null;
  days: { day: number; start: string; end: string }[];
};

const SWITCH = "Use working hours";
const SAVE_OFFLINE = "Working hours need a connection. Try again when you are online.";

const DEFAULTS: WorkingHours = {
  enabled: false,
  timeZone: null,
  days: [1, 2, 3, 4, 5].map((day) => ({ day, start: "09:00", end: "17:00" })),
};

async function loadSettings(): Promise<WorkingHours> {
  const res = await api(OWNER, "GET", "/calendars/working-hours");
  expect(res.status, "GET /calendars/working-hours").toBe(200);
  return res.json as WorkingHours;
}

/** Back to the defaults, so other live specs start with the switch off. */
async function resetSettings(): Promise<void> {
  const res = await api(OWNER, "PUT", "/calendars/working-hours", DEFAULTS);
  expect(res.status, "PUT /calendars/working-hours").toBe(200);
}

async function expectCard(page: Page) {
  await expect(page.getByRole("switch", { name: SWITCH })).toHaveAttribute("aria-checked", "true");
  await expect(page.getByRole("textbox", { name: "Monday start" })).toHaveValue("08:00");
  await expect(page.getByRole("switch", { name: "Work on Friday" })).toHaveAttribute(
    "aria-checked",
    "false",
  );
}

test.describe("Working hours in two tabs, across a reload and offline", () => {
  test.beforeAll(resetSettings);
  test.afterAll(resetSettings);

  test("a save in one tab shows in the other; an offline save stores nothing", async ({
    browser,
  }) => {
    const context = await openUser(browser, OWNER);
    const tabA = (await context.newPage()) as Tab;
    const tabB = (await context.newPage()) as Tab;

    for (const tab of [tabA, tabB]) {
      await tab.goto("/settings/calendar");
      await expect(tab.getByRole("switch", { name: SWITCH })).toHaveAttribute(
        "aria-checked",
        "false",
      );
    }

    // Tab A: switch on, Monday from 08:00 (applied when the field is left), Friday off.
    await tabA.getByRole("switch", { name: SWITCH }).click();
    const mondayStart = tabA.getByRole("textbox", { name: "Monday start" });
    await mondayStart.fill("08:00");
    await mondayStart.blur();
    await tabA.getByRole("switch", { name: "Work on Friday" }).click();
    await expect(tabA.getByRole("switch", { name: "Work on Friday" })).toHaveAttribute(
      "aria-checked",
      "false",
    );

    // Tab B follows without a reload.
    await expectCard(tabB);

    // The server has it.
    await expect
      .poll(async () => (await loadSettings()).days.find((d) => d.day === 5))
      .toBeUndefined();
    const stored = await loadSettings();
    expect(stored.enabled).toBe(true);
    expect(stored.timeZone).not.toBeNull();
    expect(stored.days.find((d) => d.day === 1)).toMatchObject({ start: "08:00", end: "17:00" });

    // A reload reads the same state back.
    await tabA.reload();
    await expectCard(tabA);

    // Offline: the change shows the error toast and is not stored.
    await setTabOffline(tabA, true);
    const tuesdayEnd = tabA.getByRole("textbox", { name: "Tuesday end" });
    await tuesdayEnd.fill("18:00");
    await tuesdayEnd.blur();
    await expect(tabA.getByText(SAVE_OFFLINE).first()).toBeVisible();
    await setTabOffline(tabA, false);
    expect((await loadSettings()).days.find((d) => d.day === 2)).toMatchObject({ end: "17:00" });

    await context.close();
  });
});
