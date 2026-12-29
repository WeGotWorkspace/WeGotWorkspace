// A collaborator removed from the note's group leaves the live session (live app and API, #1760).
//
// Admin and a teammate have the same group note open and see each other in
// "Connected editors". Admin then removes the teammate from the group. The
// teammate's open tab gets a 403 from the signaling poll, shows "Access lost"
// and leaves the mesh; admin's roster drops the teammate without a reload.
import { expect, test } from "./helpers/live-test";
import {
  api,
  ensureTeamNotebook,
  openNotesTab,
  openUser,
  OWNER,
  TEAM_NOTEBOOK,
  TEAM_SLUG,
  TEAMMATE,
  warmUpApp,
} from "./helpers/notes-matrix";
import { NOTE_EDITOR } from "./helpers/notes-live";
import { adminAddTeamMember, adminRemoveTeamMember, describeAdmin } from "./helpers/admin-jmap";

test.use({ storageState: { cookies: [], origins: [] } });

test("a member removed from the group loses the open live note", async ({ browser }) => {
  test.setTimeout(240_000);
  await warmUpApp(browser);
  await ensureTeamNotebook();
  const events: string[] = [];
  const uid = crypto.randomUUID();
  const path = `/notes/notebooks/${TEAM_NOTEBOOK}/${uid}`;
  await api(OWNER, "POST", "/notes/items", {
    uid,
    notebookId: TEAM_NOTEBOOK,
    title: `Access lost ${uid.slice(0, 8)}`,
    body: `Shared text ${Date.now()}.`,
  });

  const adminContext = await openUser(browser, OWNER);
  const memberContext = await openUser(browser, TEAMMATE);
  try {
    const admin = await openNotesTab(adminContext, OWNER, "admin", events);
    await admin.goto(path);
    await admin.locator(NOTE_EDITOR).first().waitFor({ timeout: 60_000 });
    const member = await openNotesTab(memberContext, TEAMMATE, "member", events);
    await member.goto(path);
    await member.locator(NOTE_EDITOR).first().waitFor({ timeout: 60_000 });

    // The session is live: each roster lists the other user, not yourself.
    const adminRoster = admin.getByLabel("Connected editors");
    const memberRoster = member.getByLabel("Connected editors");
    const avatars = (roster: typeof adminRoster) => roster.locator(".people-stack__avatar");
    await expect(avatars(adminRoster)).toHaveCount(1, { timeout: 60_000 });
    await expect(avatars(memberRoster)).toHaveCount(1, { timeout: 60_000 });

    // Each avatar names the other user (the awareness username), by display name.
    const members = await api(OWNER, "GET", `/teams/${TEAM_SLUG}/members`);
    const names = new Map(
      (members.json as { list: { username: string; displayName: string }[] }).list.map((m) => [
        m.username,
        m.displayName,
      ]),
    );
    await expect(avatars(adminRoster).getByLabel(names.get(TEAMMATE)!)).toHaveCount(1);
    await expect(avatars(memberRoster).getByLabel(names.get(OWNER)!)).toHaveCount(1);

    const refused = member.waitForResponse(
      (response) =>
        response.status() === 403 &&
        response.url().includes("/api/v1/rooms/") &&
        new URL(response.url()).pathname.endsWith("/events"),
      { timeout: 60_000 },
    );
    const removed = await adminRemoveTeamMember(OWNER, TEAM_SLUG, TEAMMATE);
    expect(removed.ok, describeAdmin(removed)).toBe(true);

    // A linked mesh polls about every 20 seconds.
    await refused;
    await expect(member.getByText("Access lost").first()).toBeVisible({ timeout: 60_000 });
    await expect(
      member
        .getByText("You no longer have access to this note. Unsaved edits were not stored.")
        .first(),
    ).toBeVisible();

    // The teammate is gone from admin's roster, with no reload.
    await expect(avatars(adminRoster)).toHaveCount(0, { timeout: 60_000 });
  } finally {
    for (const event of events)
      test.info().annotations.push({ type: "page error", description: event });
    await adminAddTeamMember(OWNER, TEAM_SLUG, TEAMMATE).catch(() => undefined);
    await adminContext.close().catch(() => undefined);
    await memberContext.close().catch(() => undefined);
    await api(OWNER, "DELETE", `/notes/items/${uid}`).catch(() => undefined);
  }
});
