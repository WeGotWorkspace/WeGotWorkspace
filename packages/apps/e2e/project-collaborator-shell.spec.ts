import { mkdirSync } from "node:fs";
import { expect, test, type Locator, type Page } from "./helpers/live-test";
import { openUser, passwordFor } from "./helpers/live-matrix";
import { collaboratorWorld, openGuest } from "./helpers/project-collaborators";

/**
 * A Project collaborator's shell (#2841 chunk G), with three people: team admin A invites from
 * the Edit Project dialog (the same section as the share dialog), collaborator C works in the
 * Project's apps with a short Settings and a filter of their Projects, and member B sees C
 * marked External in the channel. `WGW_E2E_SHOTS` keeps screenshots for the walkthrough.
 */

test.use({ storageState: { cookies: [], origins: [] }, actionTimeout: 15_000 });

const API = process.env.WGW_E2E_API_URL ?? "http://127.0.0.1:9080";
const SHOTS = process.env.WGW_E2E_SHOTS;

async function shot(target: Page | Locator, name: string): Promise<void> {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  await target.screenshot({ path: `${SHOTS}/${name}.png` });
}

/** A folder in A's Drive over WebDAV, to open its share dialog. */
async function makeFolder(user: string, name: string): Promise<void> {
  const response = await fetch(`${API}/files/users/${user}/${encodeURIComponent(name)}`, {
    method: "MKCOL",
    headers: {
      Authorization: `Basic ${Buffer.from(`${user}:${passwordFor(user)}`).toString("base64")}`,
    },
  });
  if (!response.ok) throw new Error(`MKCOL ${name} failed (${response.status})`);
}

const section = (scope: Locator) =>
  scope.locator(".share-access-card").filter({ hasText: "People from outside" });

test("a collaborator gets the Project's apps, and colleagues see them as External", async ({
  browser,
}) => {
  test.setTimeout(300_000);
  const { run, lead, mate, project, guest } = await collaboratorWorld();
  const projectName = `Launch ${run}`;
  const folder = `Brief ${run}`;
  await makeFolder(lead, folder);

  const leadContext = await openUser(browser, lead);
  const guestContext = await openGuest(browser, guest);
  const mateContext = await openUser(browser, mate);
  try {
    // A: the share dialog's section, then the same section in the Edit Project dialog.
    const a = await leadContext.newPage();
    await a.goto("/drive?view=folder&path=My%20Drive");
    const tile = a
      .getByText(folder, { exact: true })
      .locator("xpath=ancestor::*[.//button[@aria-label='More actions']][1]");
    await tile.getByRole("button", { name: "More actions" }).click();
    await a.getByRole("menuitem", { name: "Share", exact: true }).click();
    const share = a.getByRole("dialog", { name: new RegExp(`Share ${folder}`) });
    await expect(section(share)).toBeVisible({ timeout: 30_000 });
    await shot(section(share), "1a-share-dialog-section");
    await a.keyboard.press("Escape");

    await a.goto("/settings/memberships");
    await a
      .getByText(projectName, { exact: true })
      .locator("xpath=ancestor::*[.//button[normalize-space()='Edit']][1]")
      .getByRole("button", { name: "Edit", exact: true })
      .click();
    const edit = a.getByRole("dialog", { name: "Edit Project" });
    const people = section(edit);
    await expect(people.getByText(`Gina ${run}`)).toBeVisible({ timeout: 30_000 });
    await expect(people.getByText("They reach this Project's calendar")).toBeVisible();
    // No access to choose: a collaborator is a member without management.
    await expect(people.getByRole("combobox")).toHaveCount(0);

    const invite = people.getByRole("textbox");
    await invite.fill(`olaf-${run}@outside.example`);
    await people.getByRole("button", { name: "Invite" }).click();
    const olafAddress = `olaf-${run}@outside.example`;
    const olafMenu = people.getByRole("button", { name: `More options: ${olafAddress}` });
    await expect(olafMenu).toBeVisible({ timeout: 30_000 });
    await expect(people.getByText("Invited", { exact: true })).toBeVisible();
    await invite.fill(`${mate}@example.test`);
    await people.getByRole("button", { name: "Invite" }).click();
    await expect(a.getByText("Add them to the Team instead.")).toBeVisible({ timeout: 30_000 });
    await shot(people, "1b-edit-project-section");

    await olafMenu.click();
    await a.getByRole("menuitem", { name: "Remove from Project" }).click();
    await expect(olafMenu).toHaveCount(0, { timeout: 30_000 });
    await a.keyboard.press("Escape");

    // C: every app but Contacts, no Dashboard; a filter of their Projects; a short Settings.
    const c = await guestContext.newPage();
    await c.goto("/calendar");
    const rail = c.getByRole("navigation", { name: "Apps" });
    for (const app of [
      "Calendar",
      "Tasks",
      "Notes",
      "Docs",
      "Drive",
      "Sheets",
      "Meet",
      "Settings",
    ]) {
      await expect(rail.getByRole("link", { name: new RegExp(`^Open ${app}`) })).toBeVisible({
        timeout: 30_000,
      });
    }
    await expect(
      rail.getByRole("link", { name: /^Open (Contacts|Dashboard|Mail|Admin)/ }),
    ).toHaveCount(0);
    await expect(
      c.getByRole("button", { name: projectName }).or(c.getByText(projectName)).first(),
    ).toBeVisible({
      timeout: 30_000,
    });
    await shot(c, "2-collaborator-calendar-rail");

    await c.getByRole("combobox", { name: "Project" }).click();
    await expect(c.getByRole("option", { name: "All my Projects" })).toBeVisible();
    await expect(c.getByRole("option", { name: projectName })).toBeVisible();
    await expect(c.getByRole("option", { name: /Personal/ })).toHaveCount(0);
    await shot(c, "3-collaborator-project-filter");
    await c.keyboard.press("Escape");

    await c.goto("/settings");
    const nav = c.getByRole("complementary");
    for (const item of [
      "Profile",
      "Teams & Projects",
      "Appearance",
      "Calendar",
      "Tasks",
      "Notes",
      "Docs",
      "Meet",
    ]) {
      await expect(nav.getByRole("button", { name: item, exact: true })).toBeVisible({
        timeout: 30_000,
      });
    }
    for (const item of [
      "Security",
      "Offline",
      "Incoming email",
      "Contacts",
      "Diagnostics",
      "About",
      "AI assistants",
    ]) {
      await expect(nav.getByRole("button", { name: item, exact: true })).toHaveCount(0);
    }
    await expect(c.getByText("Password", { exact: true })).toHaveCount(0);
    await shot(c, "4a-collaborator-settings-profile");
    await nav.getByRole("button", { name: "Teams & Projects", exact: true }).click();
    await expect(c.getByText(projectName).first()).toBeVisible({ timeout: 30_000 });
    await shot(c, "4b-collaborator-settings-projects");

    // B sees C's message in the channel with the External tag; C sees no tags.
    const channel = project.resources.channelId;
    const body = `hello from outside ${run}`;
    await c.goto(`/meet/channels/${encodeURIComponent(channel)}`);
    const box = c.getByRole("textbox").last();
    await box.fill(body);
    await box.press("Enter");
    await expect(c.locator(".chat-message").filter({ hasText: body }).first()).toBeVisible({
      timeout: 60_000,
    });
    const b = await mateContext.newPage();
    await b.goto(`/meet/channels/${encodeURIComponent(channel)}`);
    const message = b.locator(".chat-message").filter({ hasText: body }).first();
    await expect(message).toBeVisible({ timeout: 60_000 });
    await expect(
      message.locator(".chat-message__header").getByText("External", { exact: true }),
    ).toBeVisible();
    await shot(b, "5a-member-sees-external-tag");

    await expect(
      c.locator(".chat-message__header").getByText("External", { exact: true }),
    ).toHaveCount(0);
  } finally {
    await Promise.all([leadContext.close(), guestContext.close(), mateContext.close()]);
  }
});
