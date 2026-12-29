import { expect, test } from "./helpers/live-test";
import { api, openUser, OWNER, passwordFor } from "./helpers/live-matrix";
import { setTeamAdmin, setTeamMember } from "./helpers/teams-jmap";

/**
 * Team members update on push (#3227).
 *
 * Team admin A has the members dialog of Team T open (Settings → Teams & Projects). Team admin B
 * adds X to T in another browser context: A's dialog lists X without a reload. B removes X: X
 * leaves A's dialog, again without a reload.
 */

test.use({ storageState: { cookies: [], origins: [] }, actionTimeout: 15_000 });

test("a team admin's members dialog follows another admin's changes", async ({ browser }) => {
  test.setTimeout(180_000);
  const run = Date.now().toString(36);
  const adminA = `e2e-tma-${run}`;
  const adminB = `e2e-tmb-${run}`;
  const outsider = `e2e-tmx-${run}`;
  const nameX = `Outsider ${run}`;
  const team = `e2e-tmt-${run}`;

  for (const [username, displayName] of [
    [adminA, `Admin A ${run}`],
    [adminB, `Admin B ${run}`],
    [outsider, nameX],
  ]) {
    await ensureOk(
      await api(OWNER, "POST", "/admin/users", {
        username,
        password: passwordFor(username),
        displayName,
        email: `${username}@example.test`,
      }),
    );
  }
  await ensureOk(await api(OWNER, "POST", "/admin/groups", { slug: team, displayName: team }));
  for (const member of [adminA, adminB]) {
    await ensureOk(await api(OWNER, "PUT", `/admin/groups/${team}/members/${member}`));
    expect((await setTeamAdmin(OWNER, team, member, true)).status).toBe(204);
  }

  const contextA = await openUser(browser, adminA);
  try {
    const pageA = await contextA.newPage();
    await pageA.goto("/settings/memberships");
    await pageA.getByRole("button", { name: `More options: ${team}` }).click();
    await pageA.getByRole("menuitem", { name: "Edit", exact: true }).click();
    const dialog = pageA.getByRole("dialog");
    await expect(dialog.getByText(`Admin B ${run}`)).toBeVisible({ timeout: 30_000 });
    await expect(dialog.getByText(nameX)).toHaveCount(0);

    // Admin B writes from another session; A's open dialog hears it through the Team push type.
    expect((await setTeamMember(adminB, team, outsider, true)).status).toBe(204);
    await expect(dialog.getByText(nameX)).toBeVisible({ timeout: 60_000 });

    expect((await setTeamMember(adminB, team, outsider, false)).status).toBe(204);
    await expect(dialog.getByText(nameX)).toHaveCount(0, { timeout: 60_000 });
  } finally {
    await contextA.close();
  }
});

/** 200/201, or 400 "already …" for an account a previous run created. */
async function ensureOk(res: { status: number; json: unknown }): Promise<void> {
  if (res.status >= 200 && res.status < 300) return;
  const error = (res.json as { error?: string } | null)?.error ?? "";
  if (res.status === 400 && /already/i.test(error)) return;
  throw new Error(`Setup ${res.status}: ${JSON.stringify(res.json)}`);
}
