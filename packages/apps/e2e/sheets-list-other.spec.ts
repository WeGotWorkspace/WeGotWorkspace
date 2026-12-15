// A list that only warns (#2668): other values are kept and marked with a text reason, and a
// list can hide its dropdown arrow. Nothing is blocked either way.
import { expect, test } from "./helpers/live-test";
import { cellAt, openSheet, OWNER, putSheet, removeSheet, TEAM_ROOT } from "./helpers/sheets-live";

test.describe.configure({ timeout: 120_000 });

const FILE = `---
sheets:
  - ref: Sheet1
    header: true
    columns:
      - ref: strict
        validate:
          list: [open, done]
      - ref: soft
        validate:
          list: [open, done]
          list_warn: true
      - ref: quiet
        validate:
          list: [open, done]
          list_arrow: false
---
strict,soft,quiet
other,other,open
open,open,open
`;

test("a warning list marks other values with a text reason; the arrow can be hidden", async ({
  page,
}) => {
  const apiPath = `${TEAM_ROOT}/e2e-list-other-${Date.now()}.ycsv`;
  await putSheet(OWNER, apiPath, FILE);
  try {
    await openSheet(page, apiPath);
    await expect(cellAt(page, 1, 1)).toHaveClass(/is-invalid/);
    await expect(cellAt(page, 1, 1)).toHaveAttribute("title", /Choose one of/);
    await expect(cellAt(page, 1, 2)).toHaveClass(/is-invalid/);
    await expect(cellAt(page, 1, 2)).toHaveAttribute("title", /^Warning: /);
    await expect(cellAt(page, 2, 2)).not.toHaveClass(/is-invalid/);

    await cellAt(page, 2, 1).click();
    await expect(page.getByTestId("cell-list-button")).toBeVisible();
    await cellAt(page, 2, 3).click();
    await expect(page.getByTestId("cell-list-button")).toHaveCount(0);
    await page.screenshot({ path: "test-results/list-other.png" });
  } finally {
    await removeSheet(OWNER, apiPath);
  }
});
