// Team member lists follow the `Team` push type (#3227).
//
// Team admins A and B both have the Team's members dialog open (Settings → Memberships → Edit).
// B adds X through the dialog's search, then removes X again. A's dialog shows each change
// without a reload, and so does the "People with access" header of the Team's Drive folder,
// open for a plain member M. The header leaves M out and shows three people, so with A, B and
// a third member N there is no "+1" until X joins. Neither page reads the roster on a timer:
// only a `Team` ring (and the write's Tier-0 wake) makes them read again.
import { expect, test, type Locator, type Page } from "./helpers/live-test";
import { OWNER, openUser, passwordFor } from "./helpers/live-matrix";
import {
  adminAddTeamMember,
  adminCreateTeam,
  adminCreateUser,
  adminDeleteTeam,
  adminDeleteUser,
  ensureAdmin,
} from "./helpers/admin-jmap";
import { setTeamAdmin } from "./helpers/teams-jmap";

const MORE_ONE = "1 more person with access";

async function ok(response: Promise<{ status: number; json: unknown }>, what: string) {
  const { status, json } = await response;
  if (status >= 300) throw new Error(`${what}: ${status} ${JSON.stringify(json)}`);
}

/** Settings → Memberships → the Team's "More options" menu → Edit: the members dialog. */
async function openMembersDialog(page: Page, team: string): Promise<Locator> {
  await page.goto("/settings/memberships");
  await page.getByRole("button", { name: `More options: ${team}` }).click({ timeout: 30_000 });
  await page.getByRole("menuitem", { name: "Edit", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: `Edit ${team}` });
  await expect(dialog.getByText("Loading members")).toHaveCount(0, { timeout: 30_000 });
  return dialog;
}

test.describe("Team members follow the Team push type", () => {
  test("a member added and removed by one team admin shows in another's dialog and a member's header without a reload", async ({
    browser,
  }) => {
    test.setTimeout(240_000);
    const run = Date.now().toString(36);
    const team = `e2e-tm-${run}`;
    const [adminA, adminB, plain, other, newcomer] = ["a", "b", "m", "n", "x"].map(
      (who) => `e2e-tm${who}-${run}`,
    );
    const newcomerName = `Xavi ${run}`;

    for (const username of [adminA, adminB, plain, other, newcomer]) {
      ensureAdmin(
        await adminCreateUser(OWNER, {
          username,
          password: passwordFor(username),
          displayName: username === newcomer ? newcomerName : username,
          email: `${username}@example.test`,
        }),
        `create ${username}`,
      );
    }
    ensureAdmin(await adminCreateTeam(OWNER, team, team), "create Team");
    for (const member of [adminA, adminB, plain, other]) {
      ensureAdmin(await adminAddTeamMember(OWNER, team, member), `add ${member}`);
    }
    for (const admin of [adminA, adminB]) {
      await ok(setTeamAdmin(OWNER, team, admin, true), `appoint ${admin}`);
    }

    const contexts = await Promise.all(
      [adminA, adminB, plain].map((user) => openUser(browser, user)),
    );
    try {
      const [a, b, m] = await Promise.all(contexts.map((context) => context.newPage()));

      // M: the Team's Drive folder; its header stacks A, B and N (no "+1").
      await m.goto(`/drive?view=folder&path=${encodeURIComponent(`Groups/${team}`)}`);
      const header = m.getByRole("group", { name: "People with access" }).first();
      await expect(header).toBeVisible({ timeout: 60_000 });
      await expect(header.getByRole("button", { name: MORE_ONE })).toHaveCount(0);

      const dialogA = await openMembersDialog(a, team);
      const dialogB = await openMembersDialog(b, team);
      await expect(dialogA.getByText(newcomerName)).toHaveCount(0);

      // B adds X through the search, as a team admin does.
      await dialogB.getByPlaceholder("Add by name or email").fill(`Xavi ${run}`);
      await dialogB.getByRole("option", { name: new RegExp(newcomerName) }).click({
        timeout: 30_000,
      });
      await expect(dialogB.getByText(newcomerName)).toBeVisible({ timeout: 30_000 });

      // A and M follow without a reload.
      await expect(dialogA.getByText(newcomerName)).toBeVisible({ timeout: 30_000 });
      await expect(header.getByRole("button", { name: MORE_ONE })).toBeVisible({
        timeout: 30_000,
      });

      // B removes X again; both follow back.
      await dialogB.getByRole("button", { name: `More options: ${newcomerName}` }).click();
      await b.getByRole("menuitem", { name: `Remove ${newcomerName}` }).click();
      await b
        .getByRole("alertdialog", { name: `Remove ${newcomerName} from ${team}?` })
        .getByRole("button", { name: "Remove", exact: true })
        .click();
      await expect(dialogB.getByText(newcomerName)).toHaveCount(0, { timeout: 30_000 });
      await expect(dialogA.getByText(newcomerName)).toHaveCount(0, { timeout: 30_000 });
      await expect(header.getByRole("button", { name: MORE_ONE })).toHaveCount(0, {
        timeout: 30_000,
      });
    } finally {
      await Promise.all(contexts.map((context) => context.close()));
      await adminDeleteTeam(OWNER, team);
      for (const username of [adminA, adminB, plain, other, newcomer]) {
        await adminDeleteUser(OWNER, username);
      }
    }
  });
});
