import { expect, test, type Page } from "./helpers/live-test";
import { api, openUser } from "./helpers/live-matrix";
import { collaboratorWorld, ok, openGuest } from "./helpers/project-collaborators";

/**
 * Chat in the Project channel (#2841 chunk E). The lead posts through the API and the invited
 * guest sees it; the guest sends with no call running and the lead's open tab shows it; after a
 * reload the guest still sees both. The guest's origin keeps no device database.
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

const shown = (tab: Page, body: string) => tab.getByText(body, { exact: true }).first();

test("a collaborator reads and posts in the Project channel without a device copy", async ({
  browser,
}) => {
  test.setTimeout(180_000);
  const { lead, project, guest } = await collaboratorWorld();
  const channel = project.resources.channelId;
  const url = `/meet/channels/${encodeURIComponent(channel)}`;

  await ok(
    api(lead, "POST", `/chat/channels/${encodeURIComponent(channel)}/messages`, {
      id: ulid(),
      body: "kick-off at ten",
    }),
  );

  const leadContext = await openUser(browser, lead);
  const guestContext = await openGuest(browser, guest);
  try {
    const leadTab = await leadContext.newPage();
    await leadTab.goto(url);
    await expect(shown(leadTab, "kick-off at ten")).toBeVisible({ timeout: 60_000 });

    const guestTab = await guestContext.newPage();
    await guestTab.goto(url);
    await expect(shown(guestTab, "kick-off at ten")).toBeVisible({ timeout: 60_000 });

    const box = guestTab.getByRole("textbox").last();
    await box.fill("see you there");
    await box.press("Enter");
    await expect(shown(guestTab, "see you there")).toBeVisible({ timeout: 30_000 });
    await expect(shown(leadTab, "see you there")).toBeVisible({ timeout: 60_000 });

    // The lead posts while the guest's tab is open: it arrives without a reload.
    await ok(
      api(lead, "POST", `/chat/channels/${encodeURIComponent(channel)}/messages`, {
        id: ulid(),
        body: "agenda is in the folder",
      }),
    );
    await expect(shown(guestTab, "agenda is in the folder")).toBeVisible({ timeout: 60_000 });

    // A thread reply from the guest, with no call running, is saved on the server and survives a
    // reload. (A member's channel shows another person's reply count only once the root is fetched
    // again: the incremental sync does not recount a root. That predates #2841; follow-up.)
    const root = guestTab.getByText("kick-off at ten", { exact: true }).first();
    await root.hover();
    await guestTab.getByRole("button", { name: /reply/i }).first().click();
    const replyBox = guestTab.getByRole("textbox").last();
    await replyBox.fill("thread note");
    await replyBox.press("Enter");
    await expect
      .poll(
        async () => {
          const listed = (await api(
            lead,
            "GET",
            `/chat/channels/${encodeURIComponent(channel)}/messages`,
          )) as {
            json: { list?: { body: string; parentId: string | null }[] };
          };
          return (
            listed.json.list?.some((row) => row.body === "thread note" && row.parentId !== null) ??
            false
          );
        },
        { timeout: 30_000 },
      )
      .toBe(true);

    await guestTab.reload();
    await expect(shown(guestTab, "kick-off at ten")).toBeVisible({ timeout: 60_000 });
    await expect(shown(guestTab, "see you there")).toBeVisible({ timeout: 30_000 });
    await expect(shown(guestTab, "agenda is in the folder")).toBeVisible({ timeout: 30_000 });
    const replies = guestTab.getByRole("button", { name: /1 reply/i }).first();
    await expect(replies).toBeVisible({ timeout: 30_000 });
    await replies.click();
    await expect(shown(guestTab, "thread note")).toBeVisible({ timeout: 30_000 });

    // Other domains may open the account database (the calendar does); chat stores nothing in it.
    const chatRows = await guestTab.evaluate(async () => {
      let rows = 0;
      for (const { name } of await indexedDB.databases()) {
        if (!name?.startsWith("wgw-offline-")) continue;
        const db = await new Promise<IDBDatabase>((resolve, reject) => {
          const request = indexedDB.open(name);
          request.onsuccess = () => resolve(request.result);
          request.onerror = () => reject(request.error);
        });
        for (const store of ["meet_chat_channels", "meet_chat_messages"]) {
          if (!db.objectStoreNames.contains(store)) continue;
          rows += await new Promise<number>((resolve, reject) => {
            const count = db.transaction(store).objectStore(store).count();
            count.onsuccess = () => resolve(count.result);
            count.onerror = () => reject(count.error);
          });
        }
        db.close();
      }
      return rows;
    });
    expect(chatRows).toBe(0);
  } finally {
    await leadContext.close();
    await guestContext.close();
  }
});
