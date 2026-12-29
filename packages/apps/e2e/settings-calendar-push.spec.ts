import { expect, test, type BrowserContext } from "./helpers/live-test";
import { openUser, OWNER, type Tab } from "./helpers/live-matrix";
import { saveCalendarSetting } from "./helpers/calendar-settings-jmap";

/**
 * #3228: an open Settings → Calendar pane follows a change made on another device, on push.
 * The change is saved over JMAP from outside the browser context, so no BroadcastChannel
 * carries it: only the `CalendarSettings` live source (push types `WorkingHours`,
 * `AvailabilitySettings`, `CalendarReplyMailbox`) can make the pane read it again.
 *
 * Bound: 8 s. No poll runs while push is connected (#2582), so only push can deliver it.
 */

const PUSH_BOUND_MS = 8_000;
const SWITCH = "Use working hours";
const DEFAULTS = {
  enabled: false,
  timeZone: null,
  days: [1, 2, 3, 4, 5].map((day) => ({ day, start: "09:00", end: "17:00" })),
};

test.use({ storageState: { cookies: [], origins: [] }, actionTimeout: 15_000 });

test("working hours saved on another device show in the open settings pane on push", async ({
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
    const tab = (await context.newPage()) as Tab;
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

    // Another device: on, Monday from 08:00.
    const sentAt = Date.now();
    await saveCalendarSetting("WorkingHours", {
      enabled: true,
      timeZone: "Europe/Amsterdam",
      days: [
        { day: 1, start: "08:00", end: "17:00" },
        ...[2, 3, 4, 5].map((day) => ({ day, start: "09:00", end: "17:00" })),
      ],
    });

    const timeout = Math.max(1, PUSH_BOUND_MS - (Date.now() - sentAt));
    await expect(tab.getByRole("switch", { name: SWITCH })).toHaveAttribute(
      "aria-checked",
      "true",
      { timeout },
    );
    await expect(tab.getByRole("textbox", { name: "Monday start" })).toHaveValue("08:00", {
      timeout: Math.max(1, PUSH_BOUND_MS - (Date.now() - sentAt)),
    });
    expect(navigations, "the tab never reloaded").toBe(0);
  } finally {
    await context?.close();
    await saveCalendarSetting("WorkingHours", DEFAULTS).catch(() => undefined);
  }
});
