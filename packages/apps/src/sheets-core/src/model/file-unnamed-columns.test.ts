// Columns without a name survive a save and a reopen (§4.4 H4–H6): an older save wrote
// `ref: ""`, which the reader refused, and letter formulas became `#REF!`.
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { docToText, sheetCells, textToDoc } from "./file";
import { sheetIds } from "./workbook";

function reopen(text: string): { saved: string; cells: string[][] } {
  const first = new Y.Doc();
  textToDoc(text, first);
  const saved = docToText(first);
  const second = new Y.Doc();
  textToDoc(saved, second);
  expect(docToText(second)).toBe(saved);
  return { saved, cells: sheetCells(second, sheetIds(second)[0] as string) };
}

describe("unnamed columns", () => {
  it("a sheet without a header keeps its letter formulas", () => {
    const { saved, cells } = reopen(
      "---\nsheets:\n  - ref: s\n    header: false\n---\n1,2\n3,=A1*B1\n",
    );
    expect(saved).not.toContain('ref: ""');
    expect(cells).toEqual([
      ["1", "2"],
      ["3", "=A1*B1"],
    ]);
  });

  it("an empty header cell stays empty", () => {
    const { saved, cells } = reopen("naam,,x\na,1,2\n");
    expect(saved.split("\n")).toContain("naam,,x");
    expect(cells[1]).toEqual(["a", "1", "2"]);
  });

  it("a file an older save wrote with an empty ref opens", () => {
    const { cells } = reopen(
      '---\nsheets:\n  - ref: s\n    header: false\n    columns:\n      - ref: ""\n      - ref: ""\n---\n1,2\n',
    );
    expect(cells).toEqual([["1", "2"]]);
  });
});
