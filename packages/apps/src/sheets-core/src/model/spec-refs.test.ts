// ycsv-spec §4.4 and §2: column refs in formulas as other readers see them.
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { WorkbookEngine } from "../engine/engine";
import { docToText, textToDoc } from "./file";
import { Workbook } from "./view";

function open(text: string) {
  const doc = new Y.Doc();
  textToDoc(text, doc);
  const book = new Workbook(doc);
  const engine = new WorkbookEngine(doc);
  const value = (sheetRef: string, col: string, row: number) => {
    const id = book.sheetIdByRef(sheetRef) as string;
    const view = book.view(id) as NonNullable<ReturnType<Workbook["view"]>>;
    return engine.value(id, col, view.rowIds[row - 1] as string);
  };
  return { doc, value };
}

describe("refs as the spec writes them", () => {
  it("H2: a ref ending in a digit is written quoted", () => {
    const { doc, value } = open("---\ntitle: t\n---\nkw1,x\n5,='kw1'1*2\n");
    expect(value("sheet1", "x", 1)).toBe(10);
    expect(docToText(doc)).toContain("='kw1'1*2");
  });

  it("H3: refs compare case-insensitively", () => {
    const { value } = open("---\ntitle: t\n---\nPrijs,x\n4,=prijs1*2\n");
    expect(value("sheet1", "x", 1)).toBe(8);
  });

  it("a quoted ref on another sheet", () => {
    const text = [
      "---",
      "sheets:",
      "  - ref: p",
      "  - ref: q",
      "---",
      "Prijs incl,y",
      "7,1",
      "---",
      "z",
      "=p!'Prijs incl'1*2",
      "",
    ].join("\n");
    const { doc, value } = open(text);
    expect(value("q", "z", 1)).toBe(14);
    expect(docToText(doc)).toContain("=p!'Prijs incl'1*2");
  });

  it("a cell that looks like a sheet separator is quoted", () => {
    const doc = new Y.Doc();
    textToDoc('---\ntitle: t\n---\na\n"--- "\nx\n', doc);
    const saved = docToText(doc);
    const again = new Y.Doc();
    textToDoc(saved, again);
    expect(docToText(again)).toBe(saved);
    expect(saved).toContain('"--- "');
  });
});
