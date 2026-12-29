// An open Settings → Calendar pane re-reads on push when another device changes the working hours.
//
// The open tab is the only tab of its browser context, so no BroadcastChannel reaches it: the
// change is made over JMAP from the test process, as another device would. Only the
// `CalendarSettings` push source can deliver it.
//
// Bound: 8 s. No poll runs while push is connected (#2582).
import { expect, test, type BrowserContext } from "./helpers/live-test";
import { openUser, OWNER } from "./helpers/live-matrix";
import { saveCalendarSetting } from "./helpers/calendar-settings-jmap";

const PUSH_BOUND_MS = 8_000;
const SWITCH = "Use working hours";

const DEFAULTS = {
  enabled: false,
  timeZone: null,
  days: [1, 2, 3, 4, 5].map((day) => ({ day, start: "09:00", end: "17:00" })),
};

test.use({ storageState: { cookies: [], origins: [] }, actionTimeout: 15_000 });

test("working hours changed on another device show in the open pane on push", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  let context: BrowserContext | null = null;
  try {
    await saveCalendarSetting("WorkingHours", DEFAULTS);
    context = await openUser(browser, OWNER);
    const connected = context.waitForEvent("response", {
      predicate: (response) => /\/jmap\/events\//.test(response.url()) && response.status() === 200,
      timeout: 30_000,
    });
    const tab = await context.newPage();
    await tab.goto("/settings/calendar");
    await expect(tab.getByRole("switch", { name: SWITCH })).toHaveAttribute(
      "aria-checked",
      "false",
    );
    await connected;
    let navigations = 0;
    tab.on("framenavigated", (frame) => {
      if (frame === tab.mainFrame()) navigations += 1;
    });

    const sentAt = Date.now();
    await saveCalendarSetting("WorkingHours", {
      enabled: true,
      timeZone: "Europe/Berlin",
      days: DEFAULTS.days.map((d) => (d.day === 1 ? { ...d, start: "08:00" } : d)),
    });
    const left = () => Math.max(1, PUSH_BOUND_MS - (Date.now() - sentAt));
    await expect(tab.getByRole("switch", { name: SWITCH })).toHaveAttribute(
      "aria-checked",
      "true",
      { timeout: left() },
    );
    await expect(tab.getByRole("textbox", { name: "Monday start" })).toHaveValue("08:00", {
      timeout: left(),
    });
    expect(navigations, "the tab never reloaded").toBe(0);
  } finally {
    await context?.close();
    await saveCalendarSetting("WorkingHours", DEFAULTS).catch(() => undefined);
  }
});
