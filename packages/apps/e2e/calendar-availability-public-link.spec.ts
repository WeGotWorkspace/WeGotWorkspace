// Public availability link (#2404/#2406, revision 2026-12-12): with sharing on, open the pencil
// on your own row under Team availability in Calendar, turn the link on, subscribe to it as a
// stranger (no cookies, no token), turn Busy only off and on, make a new link, turn it off, and
// check that turning sharing off ends a link.
//
// The feed is public, so it is read with a plain fetch: nothing from the signed-in browser
// goes with it. With Busy only it holds only "Busy" blocks (no title), and the old link must show
// nothing as soon as it is replaced or turned off.
import { expect, test } from "./helpers/live-test";
import { api, openUser, OWNER, type Tab } from "./helpers/live-matrix";
import { saveCalendarSetting } from "./helpers/calendar-settings-jmap";

const TITLE = "E2E secret salary talk";
const LINK = "/calendars/availability/public-link";

type PublicLink = { enabled: boolean; httpsUrl?: string };

async function stranger(url: string): Promise<{ status: number; body: string }> {
  const res = await fetch(url, { headers: { Accept: "text/calendar" } });
  return { status: res.status, body: await res.text() };
}

async function createBusyEvent(): Promise<string> {
  const start = new Date(Date.now() + 36 * 3600_000);
  start.setUTCMinutes(0, 0, 0);
  const res = await api(OWNER, "POST", "/jmap", {
    using: ["urn:ietf:params:jmap:core", "urn:ietf:params:jmap:calendars"],
    methodCalls: [
      [
        "CalendarEvent/set",
        {
          accountId: OWNER,
          create: {
            e: {
              calendarIds: { default: true },
              title: TITLE,
              start: start.toISOString().slice(0, 19),
              timeZone: null,
              duration: "PT1H",
              freeBusyStatus: "busy",
            },
          },
        },
        "c",
      ],
    ],
  });
  const created = (
    res.json as { methodResponses: [string, { created?: { e?: { id: string } } }][] }
  ).methodResponses[0]?.[1].created?.e?.id;
  if (!created) throw new Error("could not create the busy event");
  return created;
}

test.describe("Public availability link", () => {
  let eventId = "";

  test.beforeAll(async () => {
    await api(OWNER, "DELETE", LINK);
    // Sharing on, with the default calendar set to "Title and location" for the Busy only step.
    const settings = (await saveCalendarSetting("AvailabilitySettings", { enabled: true })) as {
      calendars: { calendarId: string; source: string }[];
    };
    const personal = settings.calendars.find((calendar) => calendar.source === "personal");
    if (personal) {
      await saveCalendarSetting("AvailabilitySettings", {
        calendars: [{ calendarId: personal.calendarId, include: true, detail: "details" }],
      });
    }
    eventId = await createBusyEvent();
  });

  test.afterAll(async () => {
    await api(OWNER, "DELETE", LINK);
    await saveCalendarSetting("AvailabilitySettings", { enabled: false });
    if (eventId) {
      await api(OWNER, "POST", "/jmap", {
        using: ["urn:ietf:params:jmap:core", "urn:ietf:params:jmap:calendars"],
        methodCalls: [["CalendarEvent/set", { accountId: OWNER, destroy: [eventId] }, "d"]],
      });
    }
  });

  test("on, read by a stranger, Busy only, made new, off", async ({ browser }) => {
    const context = await openUser(browser, OWNER);
    const page = (await context.newPage()) as Tab;
    await page.goto("/calendar");
    const pencil = page.getByRole("button", { name: "Edit your availability" });
    await pencil.hover();
    await pencil.click();
    await expect(page.getByRole("heading", { name: "Edit availability" })).toBeVisible();
    const toggle = page.getByRole("switch", { name: "Public feed" });
    await expect(toggle).toHaveAttribute("aria-checked", "false");
    expect((await api(OWNER, "GET", LINK)).json).toEqual({ enabled: false });

    // Turn on: the address shows and works for a stranger.
    await toggle.click();
    const address = page.getByRole("textbox", { name: "Web address" });
    await expect(address).toBeVisible();
    const first = await address.inputValue();
    expect(first).toMatch(/\/calendars\/availability\/feeds\/[a-z0-9]{48}$/);
    const feed = await stranger(first);
    expect(feed.status).toBe(200);
    expect(feed.body).toContain("BEGIN:VCALENDAR");
    expect(feed.body).toContain("SUMMARY:Busy");
    expect(feed.body).not.toContain(TITLE);
    for (const leak of ["LOCATION", "DESCRIPTION", "ATTENDEE", "ORGANIZER"]) {
      expect(feed.body).not.toContain(leak);
    }

    // Busy only off: the title of a "Title and location" calendar shows; back on, it is gone.
    const busyOnly = page.getByRole("switch", { name: "Busy only" });
    await expect(busyOnly).toHaveAttribute("aria-checked", "true");
    await busyOnly.click();
    await expect(busyOnly).toHaveAttribute("aria-checked", "false");
    expect((await stranger(first)).body).toContain(TITLE);
    await busyOnly.click();
    await expect(busyOnly).toHaveAttribute("aria-checked", "true");
    expect((await stranger(first)).body).not.toContain(TITLE);

    // Reopening shows the same link: it is the server's, not the page's.
    await page.reload();
    await pencil.hover();
    await pencil.click();
    await expect(page.getByRole("textbox", { name: "Web address" })).toHaveValue(first);

    // A new link: confirm, then the old address shows nothing.
    await page.getByRole("button", { name: "Regenerate URL" }).click();
    await page.getByRole("button", { name: "Regenerate URL" }).last().click();
    await expect(address).not.toHaveValue(first);
    const second = await address.inputValue();
    expect((await stranger(first)).status).toBe(404);
    expect((await stranger(second)).status).toBe(200);

    // Off: confirm, then neither address works and the API says off.
    await toggle.click();
    await page.getByRole("button", { name: "Stop publishing", exact: true }).click();
    await expect(toggle).toHaveAttribute("aria-checked", "false");
    expect((await stranger(second)).status).toBe(404);
    expect((await api(OWNER, "GET", LINK)).json as PublicLink).toEqual({ enabled: false });

    await context.close();
  });

  test("turning sharing off ends the link", async () => {
    const on = (await api(OWNER, "POST", LINK)).json as PublicLink;
    expect(on.httpsUrl).toBeTruthy();
    expect((await stranger(on.httpsUrl!)).status).toBe(200);

    await saveCalendarSetting("AvailabilitySettings", { enabled: false });
    expect((await stranger(on.httpsUrl!)).status).toBe(404);
    expect((await api(OWNER, "POST", LINK)).status).toBe(409);
    await saveCalendarSetting("AvailabilitySettings", { enabled: true });
    expect((await api(OWNER, "GET", LINK)).json).toEqual({ enabled: false });
  });
});
