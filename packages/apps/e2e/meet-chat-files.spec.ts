// Meet chat files (#1625, live app): a Drive file is attached from the composer, the
// access question comes at Send, the reader sees and opens the card (also after a reload),
// and offline the composer refuses Send without leaving a queued message behind.
import { expect, test } from "./helpers/live-test";
import { dav, home, putDoc } from "./helpers/docs-matrix";
import { api, openUser, OWNER, setTabOffline, TEAMMATE, type Tab } from "./helpers/live-matrix";

test.use({ actionTimeout: 15_000, storageState: { cookies: [], origins: [] } });

function run(): string {
  return `ci${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`;
}

async function ok(res: { status: number; json: unknown }, what: string): Promise<void> {
  if (res.status < 200 || res.status >= 300) {
    throw new Error(`${what} ${res.status}: ${JSON.stringify(res.json)}`);
  }
}

async function openDm(
  context: Awaited<ReturnType<typeof openUser>>,
  user: string,
  peer: string,
  tag: string,
): Promise<Tab> {
  const tab = (await context.newPage()) as Tab;
  tab.tag = tag;
  tab.user = user;
  await tab.goto(`/meet/dms/${peer}`);
  await expect(tab.getByRole("textbox").last()).toBeVisible({ timeout: 60_000 });
  return tab;
}

/** Attach file → pick `name` in the Drive dialog → Attach. Leaves a chip in the tray. */
async function attach(tab: Tab, name: string): Promise<void> {
  await tab.getByRole("button", { name: "Attach file", exact: true }).click();
  const dialog = tab.getByRole("dialog");
  await dialog.getByText(name, { exact: true }).first().click();
  await dialog.getByRole("button", { name: "Attach", exact: true }).click();
  await expect(tab.getByText(name, { exact: true }).first()).toBeVisible();
}

const SHARE_AND_SEND = "Share and send";

test.describe("meet chat files", () => {
  test.describe.configure({ timeout: 240_000 });

  test("pick a personal file · question at Send · reader opens the card · offline refuses Send", async ({
    browser,
  }) => {
    const id = run();
    const team = `e2e-files-${id}`;
    const first = `${id}-plan.md`;
    const second = `${id}-notes.md`;
    await ok(
      await api(OWNER, "POST", "/admin/groups", { slug: team, displayName: `Files ${id}` }),
      "create team",
    );
    for (const user of [OWNER, TEAMMATE]) {
      await ok(await api(OWNER, "PUT", `/admin/groups/${team}/members/${user}`), "add member");
    }
    await putDoc(OWNER, `${home(OWNER)}/${first}`, `# Plan ${id}\n`);
    await putDoc(OWNER, `${home(OWNER)}/${second}`, `# Notes ${id}\n`);
    const ownerContext = await openUser(browser, OWNER);
    const mateContext = await openUser(browser, TEAMMATE);
    try {
      const tabA = await openDm(ownerContext, OWNER, TEAMMATE, "A");
      const tabB = await openDm(mateContext, TEAMMATE, OWNER, "B");

      // A chip joins at once, with no question.
      await attach(tabA, first);
      await expect(tabA.getByRole("button", { name: SHARE_AND_SEND })).toHaveCount(0);

      // Send asks for access: B cannot open the file yet.
      await tabA.getByRole("button", { name: "Send", exact: true }).click();
      const question = tabA.getByRole("dialog");
      await expect(question.getByText(/can't open this yet/i)).toBeVisible();
      await question.getByRole("button", { name: SHARE_AND_SEND }).click();

      // B sees the card with the name and opens it; it is still there after a reload.
      const card = tabB.getByRole("link", { name: `Open ${first}` });
      await expect(card).toBeVisible({ timeout: 60_000 });
      const [opened] = await Promise.all([tabB.context().waitForEvent("page"), card.click()]);
      await expect(opened).toHaveURL(/\/docs\?id=fn-/, { timeout: 30_000 });
      await opened.close();
      await tabB.reload();
      await expect(tabB.getByRole("link", { name: `Open ${first}` })).toBeVisible({
        timeout: 60_000,
      });

      // Offline: Attach is disabled, Send is refused, chip and text stay, nothing is queued.
      await attach(tabA, second);
      const caption = `${id} caption`;
      const box = tabA.getByRole("textbox").last();
      await box.fill(caption);
      await setTabOffline(tabA, true);
      await expect(
        tabA.getByRole("button", { name: "Files need a connection" }).first(),
      ).toBeDisabled();
      await tabA.getByRole("button", { name: "Send", exact: true }).click();
      await expect(
        tabA.getByText("Files need a connection. Remove them to send now."),
      ).toBeVisible();
      await expect(tabA.getByText(second, { exact: true }).first()).toBeVisible();
      await expect(box).toContainText(caption);
      await expect(tabA.locator("article [data-sync-state=pending]")).toHaveCount(0);

      // Back online, after a reload: still no pending message. Send once; B gets one card.
      await setTabOffline(tabA, false);
      await tabA.reload();
      await expect(tabA.locator("article [data-sync-state=pending]")).toHaveCount(0);
      await expect(tabA.getByText(caption, { exact: true })).toHaveCount(0);
      await attach(tabA, second);
      await tabA.getByRole("textbox").last().fill(caption);
      await tabA.getByRole("button", { name: "Send", exact: true }).click();
      // The second file is not open to B yet: the question comes again.
      await tabA.getByRole("button", { name: SHARE_AND_SEND }).click();
      await expect(tabB.getByRole("link", { name: `Open ${second}` })).toHaveCount(1, {
        timeout: 60_000,
      });
      // Exactly one message with the caption and the card on the server (the DM shows
      // each message in two columns, so count rows through the API, not articles).
      const dm = await api(OWNER, "POST", "/chat/dms", { principal: TEAMMATE });
      const channelId = (dm.json as { id: string }).id;
      const list = await api(
        OWNER,
        "GET",
        `/chat/channels/${encodeURIComponent(channelId)}/messages?limit=50`,
      );
      const rows = (list.json as { list: { body: string; files?: { name: string }[] }[] }).list;
      const sent = rows.filter((row) => row.body.includes(caption));
      expect(sent).toHaveLength(1);
      expect(sent[0]?.files?.map((file) => file.name)).toEqual([second]);
    } finally {
      await ownerContext.close();
      await mateContext.close();
      await dav(OWNER, "DELETE", `${home(OWNER)}/${first}`).catch(() => undefined);
      await dav(OWNER, "DELETE", `${home(OWNER)}/${second}`).catch(() => undefined);
      await api(OWNER, "DELETE", `/admin/groups/${team}`).catch(() => undefined);
    }
  });
});
