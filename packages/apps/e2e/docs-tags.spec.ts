// Tags on Docs documents (#2402): row menu Tags, reload, a second tab, offline queueing and
// the selection bar's bulk Tag.
import { expect, test, type Page } from "./helpers/live-test";
import {
  blockReachabilityAndApi,
  docsHomeRow,
  gotoDocsHome,
  loginToDocs,
  myDriveDocSearchPath,
  restoreNetwork,
  seedDocAtPath,
} from "./helpers/docs-live";

const RUN = Date.now().toString(36);
const FIRST = `e2e-tags-a-${RUN}.md`;
const SECOND = `e2e-tags-b-${RUN}.md`;

function chips(page: Page, fileName: string) {
  return docsHomeRow(page, fileName).getByTestId("drive-row-tags");
}

/** Row menu → Tags, type the tag, confirm with Enter, close with Done. */
async function addTagFromRowMenu(page: Page, fileName: string, tag: string, online: boolean) {
  const row = docsHomeRow(page, fileName);
  await row.hover();
  await row.getByRole("button", { name: "More actions" }).click();
  await page.getByRole("menuitem", { name: "Tags" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByText("Add a tag").click();
  await page.keyboard.type(tag);
  const sent = online
    ? page.waitForResponse(
        (response) =>
          response.url().includes("/api/v1/jmap") &&
          (response.request().postData() ?? "").includes("tagsAdd"),
      )
    : Promise.resolve(null);
  await page.keyboard.press("Enter");
  await sent;
  await expect(dialog.getByText(tag, { exact: true })).toBeVisible();
  await dialog.getByRole("button", { name: "Done" }).click();
  await expect(dialog).toBeHidden();
}

test.describe("Docs tags (live app)", () => {
  test("a tag is added from the row menu, survives a reload, shows in a second tab, queues offline and tags two documents at once", async ({
    page,
    context,
  }) => {
    test.setTimeout(300_000);
    await loginToDocs(page);
    await seedDocAtPath(`/${myDriveDocSearchPath(FIRST)}`, `# First ${RUN}\n`);
    await seedDocAtPath(`/${myDriveDocSearchPath(SECOND)}`, `# Second ${RUN}\n`);
    await gotoDocsHome(page);
    await expect(docsHomeRow(page, FIRST)).toBeVisible({ timeout: 30_000 });

    // Add: the chip is in the dialog and on the row.
    await addTagFromRowMenu(page, FIRST, "review", true);
    await expect(chips(page, FIRST)).toContainText("review");

    // Reload: still there.
    await page.reload();
    await expect(chips(page, FIRST)).toContainText("review", { timeout: 30_000 });

    // Second tab on the same account.
    const second = await context.newPage();
    await gotoDocsHome(second);
    await expect(chips(second, FIRST)).toContainText("review", { timeout: 30_000 });

    // Offline: the chip shows at once, with no error toast; the write waits in the outbox.
    await blockReachabilityAndApi(page);
    await page.reload();
    await expect(docsHomeRow(page, FIRST)).toBeVisible({ timeout: 30_000 });
    await addTagFromRowMenu(page, FIRST, "client-a", false);
    await expect(chips(page, FIRST)).toContainText("client-a");
    await expect(page.locator("[data-sonner-toast][data-type='error']")).toHaveCount(0);

    // Back online: the second tab gets it.
    await restoreNetwork(page);
    await page.reload();
    await expect
      .poll(
        async () => {
          await second.reload();
          return (await chips(second, FIRST).textContent()) ?? "";
        },
        { timeout: 90_000, intervals: [3_000] },
      )
      .toContain("client-a");

    // Bulk: select both documents, Tag in the selection bar.
    await docsHomeRow(page, FIRST).click();
    await docsHomeRow(page, SECOND).click({ modifiers: ["ControlOrMeta"] });
    await page.getByRole("button", { name: "Tag", exact: true }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByText("Add a tag").click();
    await page.keyboard.type("bulk");
    await page.keyboard.press("Enter");
    await dialog.getByRole("button", { name: "Done" }).click();
    await expect(chips(page, FIRST)).toContainText("bulk", { timeout: 30_000 });
    await expect(chips(page, SECOND)).toContainText("bulk", { timeout: 30_000 });
  });
});
