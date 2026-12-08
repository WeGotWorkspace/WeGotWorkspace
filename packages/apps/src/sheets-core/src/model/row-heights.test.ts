import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { docToText, textToDoc } from "./file";
import { readRowHeights, setRowHeights } from "./ops";
import { partsOf, sheetIds, sheetsOf } from "./workbook";

const TEXT =
  "---\nheader: true\ncolumns:\n  - ref: a\n    style:\n      wrap: true\nrow_heights:\n  2: 80\n  9: 50\n---\na\nx\ny\nz\n";

describe("row_heights (spec §3.8)", () => {
  it("is read by data row number and written back", () => {
    const doc = new Y.Doc();
    textToDoc(TEXT, doc);
    const id = sheetIds(doc)[0] as string;
    const sheet = { doc, id };
    const rowIds = [...partsOf(sheetsOf(doc).get(id) as Y.Map<unknown>).rowData.keys()];
    expect(
      Object.values(readRowHeights(partsOf(sheetsOf(doc).get(id) as Y.Map<unknown>).meta)),
    ).toEqual([80]);
    const saved = docToText(doc);
    expect(saved).toContain("row_heights:");
    expect(saved).toMatch(/row_heights:\n\s+"?2"?: 80/);
    // A height for a row that does not exist (9) is dropped.
    expect(saved).not.toContain("50");
    // Setting and clearing.
    setRowHeights(sheet, [rowIds[0] as string], 100);
    expect(docToText(doc)).toMatch(/"?1"?: 100/);
    setRowHeights(sheet, rowIds, undefined);
    expect(docToText(doc)).not.toContain("row_heights");
  });

  it("follows its row when rows are inserted above", () => {
    const doc = new Y.Doc();
    textToDoc(TEXT, doc);
    const id = sheetIds(doc)[0] as string;
    const p = partsOf(sheetsOf(doc).get(id) as Y.Map<unknown>);
    p.rowOrder.insert(0, ["new-row"]);
    p.rowData.set("new-row", new Y.Map<string>());
    expect(docToText(doc)).toMatch(/"?3"?: 80/);
  });

  it("the wrap style of a column survives a save", () => {
    const doc = new Y.Doc();
    textToDoc(TEXT, doc);
    expect(docToText(doc)).toMatch(/wrap: true/);
  });

  it("keeps both heights when two docs resize different rows", () => {
    const a = new Y.Doc();
    textToDoc("---\nheader: true\n---\na\nx\ny\nz\n", a);
    const b = new Y.Doc();
    Y.applyUpdate(b, Y.encodeStateAsUpdate(a));
    const id = sheetIds(a)[0] as string;
    const rowIds = [...partsOf(sheetsOf(a).get(id) as Y.Map<unknown>).rowData.keys()];
    // Start from a shared heights map, then both resize a different row at once.
    setRowHeights({ doc: a, id }, [rowIds[0] as string], 50);
    Y.applyUpdate(b, Y.encodeStateAsUpdate(a));
    setRowHeights({ doc: a, id }, [rowIds[1] as string], 60);
    setRowHeights({ doc: b, id }, [rowIds[2] as string], 70);
    Y.applyUpdate(a, Y.encodeStateAsUpdate(b));
    Y.applyUpdate(b, Y.encodeStateAsUpdate(a));
    for (const doc of [a, b])
      expect(readRowHeights(partsOf(sheetsOf(doc).get(id) as Y.Map<unknown>).meta)).toEqual({
        [rowIds[0] as string]: 50,
        [rowIds[1] as string]: 60,
        [rowIds[2] as string]: 70,
      });
  });
});
