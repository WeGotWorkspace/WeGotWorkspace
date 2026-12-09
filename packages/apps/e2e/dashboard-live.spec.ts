import { expect, test } from "./helpers/live-test";
import {
  dmChannel,
  postDm,
  pushConnected,
  signedInContext,
  tokenFor,
} from "./helpers/notifications-live";
import { cleanUpCase, createList, createTask, readAllNotifications } from "./helpers/tasks-matrix";
import { OWNER, TEAMMATE } from "./helpers/live-matrix";

/**
 * The dashboard follows the doorbell: a task due today made in another tab and a
 * teammate's DM show up in the open Overview without a reload, and are still there
 * after one.
 */

test.use({ storageState: { cookies: [], origins: [] }, actionTimeout: 15_000 });

function today(): string {
  const date = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

test("the dashboard shows a new due task and a teammate's DM without a reload", async ({
  browser,
}) => {
  const id = `dash${Date.now().toString(36)}`;
  const ownerToken = await tokenFor("admin");
  const memberToken = await tokenFor("member");
  const context = await signedInContext(browser, ownerToken);
  try {
    const channelId = await dmChannel(context, ownerToken, "member");
    const tabA = await context.newPage();
    const tabB = await context.newPage();
    const connected = pushConnected(context);
    await tabA.goto("/overview");
    await expect(tabA.getByRole("heading", { level: 1 })).toContainText(/^Good /, {
      timeout: 30_000,
    });
    await connected;
    await tabB.goto("/tasks");
    await tabB.waitForLoadState("networkidle");

    // Tab B's account creates a task due today in a personal list.
    const list = await createList(`L ${id}`);
    const title = `due today ${id}`;
    await createTask(list, title, { due: `${today()}T00:00:00`, showWithoutTime: true });
    const needsYou = tabA.getByRole("region", { name: "Needs you" });
    await expect(needsYou).toContainText(title, { timeout: 15_000 });

    // A teammate's DM.
    await postDm(context, memberToken, channelId, `hello ${id}`);
    const chats = tabA.getByRole("region", { name: "Chats" });
    await expect(chats).toContainText("messaged you", { timeout: 15_000 });

    await tabA.reload();
    await expect(tabA.getByRole("region", { name: "Needs you" })).toContainText(title, {
      timeout: 30_000,
    });
    await expect(tabA.getByRole("region", { name: "Chats" })).toContainText("messaged you", {
      timeout: 30_000,
    });
  } finally {
    await context.close();
    await cleanUpCase(id);
    for (const user of [OWNER, TEAMMATE]) await readAllNotifications(user).catch(() => undefined);
  }
});
