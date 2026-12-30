import { expect, test, type Page } from "./helpers/live-test";
import { api, openUser } from "./helpers/live-matrix";
import { collaboratorWorld, ok, openGuest } from "./helpers/project-collaborators";
import { removeCollaborator } from "./helpers/projects-jmap";

/**
 * Project DMs (#2841): member B and collaborator C message each other in two browser contexts,
 * each message arrives without a reload, and removing C from the Project closes the DM.
 */

test.use({ storageState: { cookies: [], origins: [] }, actionTimeout: 15_000 });

/** A client message id: 26 characters of Crockford base32, time first. */
function ulid(): string {
  const alphabet = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
  let time = Date.now();
  let head = "";
  for (let i = 0; i < 10; i += 1) {
    head = alphabet[time % 32] + head;
    time = Math.floor(time / 32);
  }
  let tail = "";
  for (let i = 0; i < 16; i += 1) tail += alphabet[Math.floor(Math.random() * 32)];
  return head + tail;
}

test("a member and a collaborator message each other, and the DM closes on removal", async ({
  browser,
}) => {
  test.setTimeout(240_000);
  const { run, lead, mate, project, guest } = await collaboratorWorld();

  const people = (await ok(api(mate, "GET", "/chat/dm-people"))) as {
    list: { username: string }[];
  };
  expect(people.list.map((person) => person.username)).toContain(guest);

  const mateContext = await openUser(browser, mate);
  const leadContext = await openUser(browser, lead);
  const guestContext = await openGuest(browser, guest);
  try {
    const b = await mateContext.newPage();
    const c = await guestContext.newPage();
    // The lead is a second member who never opens a DM with C.
    const l = await leadContext.newPage();
    await l.goto("/meet");
    await c.goto("/meet");
    await b.goto(`/meet/dms/${encodeURIComponent(guest)}`);

    const hello = `hello from the team ${run}`;
    const box = b.getByRole("textbox").last();
    await box.fill(hello);
    await box.press("Enter");
    await expect(b.getByText(hello, { exact: true }).first()).toBeVisible({ timeout: 30_000 });

    // C is on /meet already: the DM reaches them without a reload.
    await c.getByText(`${mate}`, { exact: false }).first().click({ timeout: 60_000 });
    await expect(c.getByText(hello, { exact: true }).first()).toBeVisible({ timeout: 60_000 });

    const answer = `thanks, on it ${run}`;
    const reply = c.getByRole("textbox").last();
    await reply.fill(answer);
    await reply.press("Enter");
    await expect(c.getByText(answer, { exact: true }).first()).toBeVisible({ timeout: 30_000 });
    await expect(b.getByText(answer, { exact: true }).first()).toBeVisible({ timeout: 60_000 });

    // The rails list each other before the removal.
    const row = (page: Page, name: string) =>
      page.locator(".meet-direct-message-row").filter({ hasText: name });
    await expect(row(b, `Gina ${run}`)).toBeVisible({ timeout: 60_000 });
    await expect(row(l, `Gina ${run}`)).toBeVisible({ timeout: 60_000 });
    await expect(row(c, mate)).toBeVisible({ timeout: 60_000 });

    // A removes C: the DM leaves C's rail and a send answers not found.
    const dm = (await ok(api(mate, "POST", "/chat/dms", { principal: guest }))) as { id: string };
    await ok(removeCollaborator(lead, project.id, guest));
    // The guest has no password: C's own token, read from the page, makes the calls.
    const asGuest = (method: string, path: string, body?: unknown) =>
      c.evaluate(
        async ([m, p, b]) => {
          const token = localStorage.getItem("wgw.api.access_token");
          const res = await fetch(`/api/v1${p}`, {
            method: m,
            headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
            body: b ? JSON.stringify(b) : undefined,
          });
          return { status: res.status, json: await res.json().catch(() => null) };
        },
        [method, path, body] as [string, string, unknown],
      );
    await expect
      .poll(
        async () => {
          const rail = await asGuest("GET", "/chat/channels");
          const list = ((rail.json as { list?: { id: string }[] } | null)?.list ?? []).map(
            (channel) => channel.id,
          );
          return rail.status !== 200 || !list.includes(dm.id);
        },
        { timeout: 90_000, intervals: [2_000] },
      )
      .toBe(true);
    const sent = await asGuest("POST", `/chat/channels/${dm.id}/messages`, {
      id: ulid(),
      body: "still there?",
    });
    expect(sent.status).toBe(404);

    // Without a reload, no rail lists the other person any more.
    for (const page of [c, b, l]) {
      await expect(row(page, page === c ? mate : `Gina ${run}`)).toHaveCount(0, {
        timeout: 60_000,
      });
    }
  } finally {
    await mateContext.close();
    await leadContext.close();
    await guestContext.close();
  }
});
