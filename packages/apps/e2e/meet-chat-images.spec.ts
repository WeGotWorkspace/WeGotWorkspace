// Meet chat images (#2495, live app): an image is uploaded from the composer,
// sent with or without a caption, seen by a second reader (also after a
// reload), carried through the offline outbox, and refused to anyone who
// cannot read the channel.
import { randomInt } from "node:crypto";
import { expect, test } from "./helpers/live-test";
import {
  api,
  openUser,
  OWNER,
  passwordFor,
  setTabOffline,
  TEAMMATE,
  type Tab,
} from "./helpers/live-matrix";
import { adminCreateUser, ensureAdmin } from "./helpers/admin-jmap";

test.use({ actionTimeout: 15_000, storageState: { cookies: [], origins: [] } });

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

function run(): string {
  return `ci${Date.now().toString(36)}${randomInt(1e4)}`;
}

async function ok(res: { status: number; json: unknown }, what: string): Promise<unknown> {
  if (res.status < 200 || res.status >= 300) {
    throw new Error(`${what} ${res.status}: ${JSON.stringify(res.json)}`);
  }
  return res.json;
}

async function createSharedChannel(name: string): Promise<string> {
  const created = (await ok(
    await api(OWNER, "POST", "/chat/channels", { name, kind: "channel" }),
    "create channel",
  )) as { id: string };
  await ok(
    await api(OWNER, "PATCH", `/chat/channels/${encodeURIComponent(created.id)}`, {
      shareWith: {
        [TEAMMATE]: { mayRead: true, mayWrite: true, mayShare: false, mayDelete: false },
      },
    }),
    "share channel",
  );
  return created.id;
}

async function openChannel(
  context: Awaited<ReturnType<typeof openUser>>,
  user: string,
  channelId: string,
  tag: string,
): Promise<Tab> {
  const tab = (await context.newPage()) as Tab;
  tab.tag = tag;
  tab.user = user;
  await tab.goto(`/meet/channels/${channelId}`);
  await expect(tab.getByRole("textbox").last()).toBeVisible({ timeout: 60_000 });
  return tab;
}

/** Adds a PNG through the composer's file input and waits until it is uploaded. */
async function addImage(tab: Tab, name: string): Promise<void> {
  await tab
    .locator("input[type=file]")
    .first()
    .setInputFiles({ name, mimeType: "image/png", buffer: PNG });
  const tile = tab.locator(".chat-composer-images__item").first();
  await expect(tile).toBeVisible();
  await expect(tile).not.toHaveAttribute("data-status", "uploading", { timeout: 30_000 });
  await expect(tile).not.toHaveAttribute("data-status", "failed");
}

/** A message image that has loaded: an `<img>` with pixels, not the "Image unavailable" tile. */
async function expectLoadedImage(tab: Tab, name: string): Promise<void> {
  const img = tab.locator(`.chat-message-images__img[alt="${name}"]`).first();
  await expect(img).toBeVisible({ timeout: 30_000 });
  await expect
    .poll(() => img.evaluate((el) => (el as HTMLImageElement).naturalWidth), { timeout: 30_000 })
    .toBeGreaterThan(0);
  await expect(tab.getByText("Image unavailable")).toHaveCount(0);
}

async function deleteChannel(channelId: string): Promise<void> {
  await api(OWNER, "DELETE", `/chat/channels/${encodeURIComponent(channelId)}`).catch(
    () => undefined,
  );
}

test.describe("meet chat images", () => {
  test.describe.configure({ timeout: 180_000 });

  test("upload, send with no caption · a second reader sees the image, also after a reload", async ({
    browser,
  }) => {
    const channelId = await createSharedChannel(`${run()} images`);
    const ownerContext = await openUser(browser, OWNER);
    const mateContext = await openUser(browser, TEAMMATE);
    try {
      const tabA = await openChannel(ownerContext, OWNER, channelId, "A");
      const tabB = await openChannel(mateContext, TEAMMATE, channelId, "B");

      await addImage(tabA, "pixel.png");
      const sendButton = tabA.getByRole("button", { name: "Send", exact: true });
      await expect(sendButton).toBeEnabled();
      await sendButton.click();

      await expectLoadedImage(tabA, "pixel.png");
      await expectLoadedImage(tabB, "pixel.png");

      await tabB.reload();
      await expectLoadedImage(tabB, "pixel.png");
    } finally {
      await ownerContext.close();
      await mateContext.close();
      await deleteChannel(channelId);
    }
  });

  test("offline after the upload · the queued send keeps its image", async ({ browser }) => {
    const id = run();
    const channelId = await createSharedChannel(`${id} offline images`);
    const ownerContext = await openUser(browser, OWNER);
    const mateContext = await openUser(browser, TEAMMATE);
    try {
      const tabA = await openChannel(ownerContext, OWNER, channelId, "A");
      const tabB = await openChannel(mateContext, TEAMMATE, channelId, "B");

      await addImage(tabA, "queued.png");
      await setTabOffline(tabA, true);
      const attach = tabA.getByRole("button", { name: "Images need a connection" });
      await expect(attach).toBeVisible();
      await expect(attach).toBeDisabled();

      const caption = `${id} queued caption`;
      const box = tabA.getByRole("textbox").last();
      await box.fill(caption);
      await box.press("Enter");
      await expect(tabA.getByText(caption, { exact: true }).first()).toBeVisible();
      // The upload is a JMAP blob the tab still holds in memory, so the queued message's
      // tile shows the picture while offline, before the server has stored it.
      await expect(tabA.locator("article [data-sync-state=pending]").first()).toBeVisible();
      await expectLoadedImage(tabA, "queued.png");

      await setTabOffline(tabA, false);
      await expect(tabB.getByText(caption, { exact: true }).first()).toBeVisible({
        timeout: 60_000,
      });
      await expectLoadedImage(tabB, "queued.png");
    } finally {
      await ownerContext.close();
      await mateContext.close();
      await deleteChannel(channelId);
    }
  });

  test("a user who cannot read the channel gets 404 for its image", async ({ browser }) => {
    const id = run();
    const channelId = await createSharedChannel(`${id} private images`);
    const outsider = `e2e-ci-${id}`;
    const ownerContext = await openUser(browser, OWNER);
    try {
      ensureAdmin(
        await adminCreateUser(OWNER, {
          username: outsider,
          password: passwordFor(outsider),
          displayName: `Outsider ${id}`,
          email: `${outsider}@example.test`,
        }),
        "create outsider",
      );
      const tabA = await openChannel(ownerContext, OWNER, channelId, "A");
      await addImage(tabA, "secret.png");
      await tabA.getByRole("button", { name: "Send", exact: true }).click();
      await expectLoadedImage(tabA, "secret.png");

      const list = (await ok(
        await api(
          OWNER,
          "GET",
          `/chat/channels/${encodeURIComponent(channelId)}/messages?limit=10`,
        ),
        "list",
      )) as { list: { attachments: { nodeId: string }[] }[] };
      const nodeId = list.list.flatMap((m) => m.attachments)[0]?.nodeId;
      expect(nodeId).toBeTruthy();

      const own = await api(OWNER, "GET", `/files/content?id=${encodeURIComponent(nodeId!)}`);
      expect(own.status).toBe(200);
      const refused = await api(
        outsider,
        "GET",
        `/files/content?id=${encodeURIComponent(nodeId!)}`,
      );
      expect(refused.status).toBe(404);
    } finally {
      await ownerContext.close();
      await deleteChannel(channelId);
    }
  });
});
