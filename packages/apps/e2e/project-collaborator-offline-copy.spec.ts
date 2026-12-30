import { expect, test } from "./helpers/live-test";
import { api } from "./helpers/live-matrix";
import { collaboratorWorld, ok, openGuest } from "./helpers/project-collaborators";
import { removeCollaborator } from "./helpers/projects-jmap";

/**
 * A collaborator's offline copy (#2841): the Project's calendar and a note are cached, an offline
 * reload still shows them, and removing the collaborator from the Project wipes the device copy.
 */

test.use({ storageState: { cookies: [], origins: [] }, actionTimeout: 15_000 });

test("a collaborator reads the Project offline, and removal wipes the copy", async ({
  browser,
}) => {
  test.setTimeout(300_000);
  const { run, lead, project, guest } = await collaboratorWorld();
  const resources = project.resources as unknown as { calendarId: string; notebookId: string };
  const eventTitle = `Kick-off ${run}`;
  const noteTitle = `Venues ${run}`;
  const noon = new Date();
  noon.setUTCHours(12, 0, 0, 0);
  await ok(
    api(lead, "POST", "/jmap", {
      using: ["urn:ietf:params:jmap:core", "urn:ietf:params:jmap:calendars"],
      methodCalls: [
        [
          "CalendarEvent/set",
          {
            accountId: lead,
            create: {
              e1: {
                "@type": "Event",
                calendarIds: { [resources.calendarId]: true },
                title: eventTitle,
                start: noon.toISOString().slice(0, 19),
                timeZone: "UTC",
                duration: "PT1H",
              },
            },
          },
          "s",
        ],
      ],
    }),
  );
  await ok(
    api(lead, "POST", "/notes/items", {
      notebookId: resources.notebookId,
      title: noteTitle,
      body: "Three halls.",
    }),
  );

  const context = await openGuest(browser, guest);
  try {
    const page = await context.newPage();
    await page.goto("/calendar");
    await expect(page.getByText(eventTitle).first()).toBeVisible({ timeout: 60_000 });
    const rail = page.getByRole("navigation", { name: "Apps" });
    await rail.getByRole("link", { name: /^Open Notes/ }).click();
    await expect(page.getByText(noteTitle).first()).toBeVisible({ timeout: 60_000 });
    await rail.getByRole("link", { name: /^Open Calendar/ }).click();
    await expect(page.getByText(eventTitle).first()).toBeVisible({ timeout: 60_000 });

    const databases = () =>
      page.evaluate(async () =>
        (await indexedDB.databases())
          .map((entry) => entry.name ?? "")
          .filter((name) => name.startsWith("wgw-offline-")),
      );
    await expect.poll(databases, { timeout: 30_000 }).not.toHaveLength(0);

    // Offline, the cached copy still shows the Project's event and note.
    await context.setOffline(true);
    await rail.getByRole("link", { name: /^Open Notes/ }).click();
    await expect(page.getByText(noteTitle).first()).toBeVisible({ timeout: 60_000 });
    await rail.getByRole("link", { name: /^Open Calendar/ }).click();
    await expect(page.getByText(eventTitle).first()).toBeVisible({ timeout: 60_000 });
    await context.setOffline(false);

    // The lead removes the collaborator: within a poll round the device copy is gone.
    await ok(removeCollaborator(lead, project.id, guest));
    await expect.poll(databases, { timeout: 120_000, intervals: [3_000] }).toHaveLength(0);

    // Offline, nothing of the Project is left to show.
    await context.setOffline(true);
    await page.goto("/notes").catch(() => undefined);
    await expect(page.getByText(noteTitle)).toHaveCount(0);
    await expect(page.getByText(eventTitle)).toHaveCount(0);
  } finally {
    await context.close();
  }
});
