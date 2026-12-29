import { expect, test, type BrowserContext } from "./helpers/live-test";
import { CALENDAR_WEEK_DATE, openCalendarWeek } from "./helpers/calendar-live";
import { api, openUser, OWNER, TEAMMATE } from "./helpers/live-matrix";
import { inboxRowsAs } from "./helpers/notifications-jmap";

/**
 * #2714: a notification's time shows in the reader's own time zone, not UTC. The invitee
 * opens the bell in a browser set to Amsterdam; the invitation's time reads as Amsterdam
 * wall-clock time for the same instant the server stored.
 */

const ZONE = "Europe/Amsterdam";
const USING = ["urn:ietf:params:jmap:core", "urn:ietf:params:jmap:calendars"];

test.use({ storageState: { cookies: [], origins: [] }, actionTimeout: 15_000 });

function clock(iso: string, timeZone: string): string {
  return new Intl.DateTimeFormat("en-GB", {
    timeZone,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(new Date(iso));
}

test("an invitation in the bell shows its time in the viewer's time zone", async ({ browser }) => {
  test.setTimeout(120_000);
  const title = `zone ${Date.now().toString(36)}`;
  let context: BrowserContext | null = null;
  let calendarId: string | null = null;
  try {
    context = await openUser(browser, TEAMMATE, { timezoneId: ZONE });
    const tab = await context.newPage();
    await openCalendarWeek(tab, CALENDAR_WEEK_DATE);

    calendarId = await createCalendar(title);
    await inviteTeammate(calendarId, title);

    // What the server stored for the invitation.
    let start = "";
    await expect
      .poll(async () => {
        const items = await inboxRowsAs(api, TEAMMATE);
        const found = items.find((i) => (i.title ?? "").includes(title));
        start = typeof found?.data?.start === "string" ? found.data.start : "";
        return start;
      })
      .not.toBe("");

    await tab.getByRole("button", { name: "Notifications" }).click();
    const row = tab.getByText(`invited you to ${title}`).first();
    await expect(row).toBeVisible({ timeout: 15_000 });
    const rowText = await row
      .locator("xpath=ancestor::*[self::li or @role='listitem'][1]")
      .innerText();

    const inZone = clock(start, ZONE);
    expect(rowText).toContain(`· ${inZone}`);
    // The same instant read as UTC is a different clock time, so this is not a UTC render.
    expect(clock(start, "UTC")).not.toBe(inZone);
    expect(rowText).not.toContain(`· ${clock(start, "UTC")} ·`);
  } finally {
    await context?.close();
    if (calendarId) {
      await jmap([
        [
          "Calendar/set",
          { accountId: OWNER, destroy: [calendarId], onDestroyRemoveEvents: true },
          "d",
        ],
      ]).catch(() => undefined);
    }
  }
});

async function jmap(methodCalls: unknown[]) {
  const res = await api(OWNER, "POST", "/jmap", { using: USING, methodCalls });
  expect(res.status, JSON.stringify(res.json)).toBe(200);
  return (res.json as { methodResponses: [string, Record<string, unknown>, string][] })
    .methodResponses;
}

async function createCalendar(name: string): Promise<string> {
  const [[, result]] = await jmap([
    ["Calendar/set", { accountId: OWNER, create: { c: { name, color: "#0ea5e9" } } }, "c"],
  ]);
  const created = (result as { created?: { c?: { id: string } } }).created?.c;
  if (!created) throw new Error(`Calendar not created: ${JSON.stringify(result)}`);
  return created.id;
}

async function inviteTeammate(calendarId: string, title: string): Promise<string> {
  const [[, result]] = await jmap([
    [
      "CalendarEvent/set",
      {
        accountId: OWNER,
        create: {
          e: {
            "@type": "Event",
            calendarIds: { [calendarId]: true },
            title,
            start: `${CALENDAR_WEEK_DATE}T09:00:00`,
            timeZone: "UTC",
            duration: "PT1H",
            participants: {
              invitee: {
                "@type": "Participant",
                email: TEAMMATE,
                name: TEAMMATE,
                roles: { attendee: true },
                participationStatus: "needs-action",
                expectReply: true,
              },
            },
          },
        },
      },
      "c",
    ],
  ]);
  const created = (result as { created?: { e?: { id: string } } }).created?.e;
  if (!created) throw new Error(`Event not created: ${JSON.stringify(result)}`);
  return created.id;
}
