// Sheets: a share revoked while the spreadsheet is open. The teammate's session meets a
// collab refusal, the rights are asked again, and the answer closes the sheet on the
// access-lost words (this device's copy kept). After the owner shares it again, "Try again"
// brings the grid back, with the value typed after the revoke still on this device.
import { expect, test } from "./helpers/live-test";
import { api } from "./helpers/live-matrix";
import {
  createShareBody,
  createdShare,
  destroyShareBody,
  destroyedShare,
  FILE_SHARE_JMAP_PATH,
} from "./helpers/file-shares-jmap";
import {
  cellAt,
  expectShown,
  openSheet,
  openUser,
  OWNER,
  putSheet,
  removeSheet,
  shown,
  TEAMMATE,
  typeInto,
  ycsv,
} from "./helpers/sheets-live";

test.use({ storageState: { cookies: [], origins: [] } });
test.describe.configure({ timeout: 180_000 });

const ACCESS_LOST_TITLE = "Access lost";
const KNOWN = "bekend";
const TYPED = "lokaal getypt";

test.describe("Sheets: a share revoked while open", () => {
  test("access-lost state, then the grid back after a new share, typed value kept", async ({
    browser,
  }) => {
    const apiPath = `/users/${OWNER}/e2e-sheet-revoke-${Date.now()}.ycsv`;
    await putSheet(OWNER, apiPath, ycsv("blad", [{ ref: "naam" }], [[KNOWN], ["leeg"]]));
    const share = async () => {
      const made = await api(
        OWNER,
        "POST",
        FILE_SHARE_JMAP_PATH,
        createShareBody(OWNER, {
          path: apiPath,
          kind: "member",
          defaultAccess: "view",
          shareWith: { [TEAMMATE]: { access: "edit" } },
        }),
      );
      expect(made.status, JSON.stringify(made.json)).toBeLessThan(300);
      return createdShare(made.json).id;
    };
    const shareId = await share();
    const teammate = await openUser(browser, TEAMMATE);
    try {
      const page = await teammate.newPage();
      await openSheet(page, apiPath);
      await expectShown(page, 1, 1, KNOWN);

      // Typed while offline, so it stays on this device until the connection is back.
      await teammate.setOffline(true);
      await typeInto(page, "naam2", TYPED);

      const revoked = await api(
        OWNER,
        "POST",
        FILE_SHARE_JMAP_PATH,
        destroyShareBody(OWNER, shareId),
      );
      expect(revoked.status, JSON.stringify(revoked.json)).toBeLessThan(300);
      destroyedShare(revoked.json, shareId);

      // Back online with the access gone: the save is attempted and refused.
      await teammate.setOffline(false);

      await expect(page.getByText(ACCESS_LOST_TITLE, { exact: true }).first()).toBeVisible({
        timeout: 60_000,
      });
      await expect(page.getByTestId("namebox")).toHaveCount(0);
      await expect(page.locator('[role="gridcell"]')).toHaveCount(0);

      await share();
      await page.getByRole("button", { name: "Try again" }).click();
      await expect(page.getByTestId("namebox")).toBeVisible({ timeout: 30_000 });
      await expectShown(page, 1, 1, KNOWN, 30_000);
      // The typed value is still on this device.
      await expect.poll(() => shown(cellAt(page, 2, 1)), { timeout: 30_000 }).toBe(TYPED);
    } finally {
      await removeSheet(OWNER, apiPath);
      await teammate.close();
    }
  });
});
