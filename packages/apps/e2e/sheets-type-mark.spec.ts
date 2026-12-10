// A value that does not fit its column's type gets the red corner and a reason (#2685),
// and loses it when the value is fixed. Nothing is blocked: the text stays as typed.
import { expect, test } from "./helpers/live-test";
import {
  cellAt,
  openSheet,
  OWNER,
  putSheet,
  removeSheet,
  TEAM_ROOT,
  typeInto,
  ycsv,
} from "./helpers/sheets-live";

test.describe.configure({ timeout: 120_000 });

const FILE = ycsv(
  "Sheet1",
  [{ ref: "naam" }, { ref: "aantal", type: "number" }, { ref: "klaar", type: "boolean" }],
  [
    ["Huur", "1", "true"],
    ["Boter", "foo", "ja"],
    ["Kaas", "", ""],
  ],
);

test("text in a number or yes/no column is flagged and the flag goes when it is fixed", async ({
  page,
}) => {
  const apiPath = `${TEAM_ROOT}/e2e-type-mark-${Date.now()}.ycsv`;
  await putSheet(OWNER, apiPath, FILE);
  try {
    await openSheet(page, apiPath);
    await expect(cellAt(page, 2, 2)).toHaveClass(/is-invalid/);
    await expect(cellAt(page, 2, 2)).toHaveAttribute("title", /Use a number\./);
    await expect(cellAt(page, 2, 3)).toHaveClass(/is-invalid/);
    await expect(cellAt(page, 2, 3)).toHaveAttribute("title", /Use true or false\./);
    // Fine values and empty cells are not flagged.
    await expect(cellAt(page, 1, 2)).not.toHaveClass(/is-invalid/);
    await expect(cellAt(page, 3, 2)).not.toHaveClass(/is-invalid/);
    await expect(cellAt(page, 3, 3)).not.toHaveClass(/is-invalid/);
    await page.screenshot({ path: "test-results/type-mark-flagged.png" });

    await typeInto(page, "aantal2", "5");
    await expect(cellAt(page, 2, 2)).not.toHaveClass(/is-invalid/);
  } finally {
    await removeSheet(OWNER, apiPath);
  }
});
