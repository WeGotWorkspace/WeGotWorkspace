import { describe, expect, it } from "vitest";
import {
  diffSpreadsheetVersions,
  sheetChanged,
  sheetVersionDiffCss,
} from "@/sheets-core/src/version-diff/sheets-version-diff";

const csv = (...lines: string[]) => `${lines.join("\n")}\n`;

describe("diffSpreadsheetVersions", () => {
  it("marks an edited cell with its older text", () => {
    const older = csv("item,price", "tea,2", "cake,3");
    const newer = csv("item,price", "tea,2", "cake,4");
    const diff = diffSpreadsheetVersions(newer, older, true);
    const [sheet] = [...diff.sheets.values()];
    expect([...sheet.changed]).toEqual([["1:1", "3"]]);
    expect(diff).toMatchObject({ cells: 1, rowsAdded: 0, rowsRemoved: 0 });
    expect(sheetChanged(sheet)).toBe(true);
  });

  it("counts added and removed rows", () => {
    const older = csv("item,price", "tea,2", "cake,3", "pie,5");
    const newer = csv("item,price", "tea,2", "pie,5", "soup,6", "bread,1");
    const diff = diffSpreadsheetVersions(newer, older, true);
    // "cake" is gone and two rows came at the end: not next to each other, so no edit.
    expect(diff).toMatchObject({ cells: 0, rowsAdded: 2, rowsRemoved: 1 });
  });

  it("finds nothing when the texts match", () => {
    const text = csv("a,b", "1,2");
    const diff = diffSpreadsheetVersions(text, text, true);
    expect(sheetChanged([...diff.sheets.values()][0])).toBe(false);
    expect(sheetVersionDiffCss([...diff.sheets.values()][0], ".x")).toBe("");
  });

  it("writes CSS on the grid's cell ids", () => {
    const diff = diffSpreadsheetVersions(csv("a", "1", "2"), csv("a", "1"), true);
    const css = sheetVersionDiffCss([...diff.sheets.values()][0], ".scope");
    expect(css).toContain('.scope [id*="-cell-1-"]');
    expect(css).toContain("--track-ins-bg");
  });
});
