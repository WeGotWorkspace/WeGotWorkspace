import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { docToText, textToDoc } from "./file";
import { deleteColumns, renameColumn } from "./ops";
import { Workbook } from "./view";
import { markIsOn, presetFromTyped, presetToTyped, styleWithFormatBarPatch } from "./cond-format";

const open = (text: string) => {
  const doc = new Y.Doc();
  textToDoc(text, doc);
  const book = new Workbook(doc);
  const id = book.sheetIds()[0] as string;
  const view = book.view(id) as NonNullable<ReturnType<Workbook["view"]>>;
  return { doc, sheet: { doc, id }, view };
};

describe("format bar patch on a whole column", () => {
  it("toggles the TRUE() base of a chain, twice", () => {
    const on = styleWithFormatBarPatch({ bold: "IF(@score < 0, TRUE())" }, "score", { bold: true });
    expect(on).toEqual({ bold: "IF(@score < 0, TRUE(), TRUE())" });
    const off = styleWithFormatBarPatch(on, "score", { bold: undefined });
    expect(off).toEqual({ bold: "IF(@score < 0, TRUE())" });
    expect(markIsOn(on?.bold, "score")).toBe(true);
    expect(markIsOn(off?.bold, "score")).toBe(false);
  });

  it("sets the base from the patch, not by flipping", () => {
    const rules = { bold: "IF(@score < 0, TRUE())" };
    expect(styleWithFormatBarPatch(rules, "score", { bold: undefined })).toEqual(rules);
    const based = { bold: "IF(@score < 0, TRUE(), TRUE())" };
    expect(styleWithFormatBarPatch(based, "score", { bold: true })).toEqual(based);
  });

  it("leaves a flag formula that is no chain as written", () => {
    for (const written of ["IF(@a > 0)", "AND(@a > 0, @b < 1)", "IF(@a < 0, TRUE(), @flag)"]) {
      expect(styleWithFormatBarPatch({ bold: written }, "a", { bold: true })).toEqual({
        bold: written,
      });
    }
  });

  it("writes a plain flag when there is no formula", () => {
    expect(styleWithFormatBarPatch(undefined, "a", { bold: true })).toEqual({ bold: true });
  });
});

describe("rename and delete reach every style formula", () => {
  const file = `---
title: t
columns:
  - ref: score
    type: number
  - ref: flag
    type: boolean
  - ref: note
    style:
      bold: AND(@score > 0, @flag)
      fill: IF(@note = @score, "#ffe599")
---
score,flag,note
1,true,a
`;

  it("renames a formula that does not start with IF(", () => {
    const { doc, view } = open(file);
    renameColumn(
      { doc, id: new Workbook(doc).sheetIds()[0] as string },
      view.colIds[0] as string,
      "punten",
    );
    const out = docToText(doc);
    expect(out).toContain("bold: AND(@punten > 0, @flag)");
    expect(out).not.toContain("@score");
  });

  it("deleting a column turns its refs in other columns' style formulas into #REF!", () => {
    const { doc, sheet } = open(file);
    deleteColumns(sheet, [0]);
    const out = docToText(doc);
    expect(out).not.toContain("@score");
    expect(out).toContain("#REF!");
  });
});

describe("percent columns", () => {
  it("scales the typed threshold to the stored fraction and back", () => {
    expect(presetFromTyped({ kind: "greater", value: 50 }, "percent")).toEqual({
      kind: "greater",
      value: 0.5,
    });
    expect(presetToTyped({ kind: "less", value: 0.07 }, "percent")).toEqual({
      kind: "less",
      value: 7,
    });
    expect(presetFromTyped({ kind: "greater", value: 50 }, "number")).toEqual({
      kind: "greater",
      value: 50,
    });
    expect(presetFromTyped({ kind: "equal", value: "x" }, "percent")).toEqual({
      kind: "equal",
      value: "x",
    });
  });
});
