// Tags on several Drive files at once (#2402): the selection bar's Tag action, online and offline.
import { expect, test, type Page } from "./helpers/live-test";
import { E2E_USERNAME } from "./helpers/notes-live";
import { seedDriveFolder } from "./helpers/drive-seed";
import { expectTagsQueued } from "./helpers/drive-upload-live";

const RUN = Date.now().toString(36);
const NAME_A = `Bulk A ${RUN}.txt`;
const NAME_B = `Bulk B ${RUN}.txt`;
// A folder of its own: in the root of My Drive the rows sit among every file other specs left,
// below what the list mounts.
const FOLDER = `Bulk tags ${RUN}`;
const LIST_URL = `/drive?view=folder&path=${encodeURIComponent(`My Drive/${FOLDER}`)}`;

function row(page: Page, name: string) {
  return page.locator(".drive-list-row", { hasText: name });
}

async function openList(page: Page) {
  await page.goto(LIST_URL);
  const list = page.getByRole("button", { name: "List view" });
  await expect(list).toBeVisible({ timeout: 30_000 });
  if ((await list.getAttribute("aria-pressed")) !== "true") await list.click();
  await expect(row(page, NAME_A)).toBeVisible({ timeout: 30_000 });
  await expect(row(page, NAME_B)).toBeVisible({ timeout: 30_000 });
}

async function selectBoth(page: Page) {
  // The name cell: a click in the Tags cell opens the row's tag editor, not a selection.
  await row(page, NAME_A).locator(".drive-list-col-name").click();
  await row(page, NAME_B)
    .locator(".drive-list-col-name")
    .click({ modifiers: ["ControlOrMeta"] });
  await expect(page.locator(".drive-selection-bar")).toBeVisible();
}

async function expectTags(page: Page, present: string[], absent: string[] = []) {
  for (const name of [NAME_A, NAME_B]) {
    const tags = row(page, name).getByTestId("drive-row-tags");
    for (const tag of present) await expect(tags).toContainText(tag, { timeout: 30_000 });
    for (const tag of absent) await expect(tags).not.toContainText(tag);
  }
}

/** Online, the edit is sent at once: wait for the server's answer, so a reload cannot cut it off. */
async function bulkEdit(
  page: Page,
  edit: { add?: string; remove?: string },
  online = true,
): Promise<void> {
  await page.locator(".drive-selection-bar").getByRole("button", { name: "Tag" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  if (edit.remove) {
    await dialog.getByRole("button", { name: `Remove tag ${edit.remove}` }).click();
  }
  if (edit.add) {
    await dialog.getByText("Add a tag").click();
    await page.keyboard.type(edit.add);
    const sent = online
      ? page.waitForResponse(
          (response) =>
            response.url().includes("/api/v1/jmap") &&
            (response.request().postData() ?? "").includes("tagsAdd"),
        )
      : Promise.resolve(null);
    await page.keyboard.press("Enter");
    await sent;
    await expect(dialog.getByText(edit.add, { exact: true })).toBeVisible();
  }
  await dialog.getByRole("button", { name: "Done" }).click();
  await expect(dialog).toBeHidden();
}

test.describe("Drive bulk tags", () => {
  test("two files are tagged from the selection bar, offline too, and Undo takes it back", async ({
    page,
    context,
  }) => {
    test.setTimeout(240_000);
    await seedDriveFolder(`/users/${E2E_USERNAME}/${FOLDER}`, [NAME_A, NAME_B]);

    // (a) Online: both rows get the tag and keep it after a reload.
    await openList(page);
    await selectBoth(page);
    await bulkEdit(page, { add: "bulk-a" });
    await expectTags(page, ["bulk-a"]);
    await page.reload();
    await expectTags(page, ["bulk-a"]);

    // (b) A second tab sees it.
    const second = await context.newPage();
    await openList(second);
    await expectTags(second, ["bulk-a"]);

    // (c) Offline: the edit shows from the local rows and waits in the outbox.
    await page.addInitScript(() => {
      Object.defineProperty(navigator, "onLine", { configurable: true, get: () => false });
    });
    await page.route("**/*", (route) => {
      const request = route.request();
      const url = new URL(request.url());
      if (request.method() === "HEAD" && url.pathname === "/") return route.abort("failed");
      if (url.pathname.includes("/api/v1/")) return route.abort("failed");
      return route.continue();
    });
    await page.evaluate(() => {
      Object.defineProperty(navigator, "onLine", { configurable: true, get: () => false });
      window.dispatchEvent(new Event("offline"));
    });
    await openList(page);
    await selectBoth(page);
    await bulkEdit(page, { remove: "bulk-a", add: "bulk-b" }, false);
    await expectTagsQueued(page);
    await page.reload();
    await expectTags(page, ["bulk-b"], ["bulk-a"]);

    // (d) Back online: the outbox flushes and the second tab sees bulk-b only.
    await page.unroute("**/*");
    await page.addInitScript(() => {
      Object.defineProperty(navigator, "onLine", { configurable: true, get: () => true });
    });
    await page.reload();
    await expect
      .poll(
        async () => {
          await second.reload();
          const texts = await Promise.all(
            [NAME_A, NAME_B].map(
              async (name) =>
                (await row(second, name).getByTestId("drive-row-tags").textContent()) ?? "",
            ),
          );
          return texts.every((text) => text.includes("bulk-b") && !text.includes("bulk-a"));
        },
        { timeout: 90_000, intervals: [3_000] },
      )
      .toBe(true);

    // (e) Online again: add bulk-c to both, Undo, and a reload shows neither with it.
    await openList(page);
    await selectBoth(page);
    await bulkEdit(page, { add: "bulk-c" });
    await expectTags(page, ["bulk-c"]);
    // Wait for the answer: a reload must not cut the undo off.
    const undone = page.waitForResponse(
      (response) =>
        response.url().includes("/api/v1/jmap") &&
        (response.request().postData() ?? "").includes("tagsRemove"),
    );
    await page.getByRole("button", { name: /undo/i }).first().click();
    await undone;
    await page.reload();
    await expectTags(page, ["bulk-b"], ["bulk-c"]);
  });
});
