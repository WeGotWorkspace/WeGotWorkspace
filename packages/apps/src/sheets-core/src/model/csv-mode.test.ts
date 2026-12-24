import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { docToText, textToDoc } from "./file";
import { isCsvMode, ycsvOnlyChange, type YcsvOnlyFeature } from "./csv-mode";
import { addSheet, updateColumns, writeCells } from "./ops";
import { sheetIds } from "./workbook";
import { Workbook } from "./view";

function csvDoc() {
  const doc = new Y.Doc();
  textToDoc("naam,bedrag\nAnn,5\nBob,7\n", doc, { origin: "seed" });
  const seen: (YcsvOnlyFeature | null)[] = [];
  doc.on("afterTransaction", (tr: Y.Transaction) => seen.push(ycsvOnlyChange(tr, doc)));
  const sheetId = sheetIds(doc)[0] as string;
  const book = new Workbook(doc);
  const view = book.view(sheetId)!;
  return { doc, seen, sheet: { doc, id: sheetId }, view };
}

describe("plain CSV mode (§2.4)", () => {
  it("a file without frontmatter is CSV and stays CSV while values change", () => {
    const { doc, seen, sheet, view } = csvDoc();
    expect(isCsvMode(doc)).toBe(true);
    writeCells(sheet, [{ rowId: view.rowIds[0]!, colId: view.colIds[1]!, value: "6" }]);
    expect(seen.at(-1)).toBeNull();
    expect(docToText(doc)).toBe("naam,bedrag\nAnn,6\nBob,7\n");
  });

  it("a formula, a column type and a second sheet are YCSV-only", () => {
    const { doc, seen, sheet, view } = csvDoc();
    writeCells(sheet, [{ rowId: view.rowIds[0]!, colId: view.colIds[1]!, value: "=1+1" }]);
    expect(seen.at(-1)).toBe("formula");
    updateColumns(sheet, [view.colIds[1]!], { type: "currency" });
    expect(seen.at(-1)).toBe("format");
    addSheet(doc);
    expect(seen.at(-1)).toBe("sheet");
  });
});
