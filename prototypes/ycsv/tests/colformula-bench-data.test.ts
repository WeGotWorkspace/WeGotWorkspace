import { expect, it } from "vitest";
import * as Y from "yjs";
import { WorkbookEngine } from "../src/sheets-core/engine/engine";
import { docToText, sheetIds, SheetView, textToDoc } from "../src/sheets-core/model";
import { benchText, COL_VARIANTS } from "../src/scale/colformula-data";

it("spike 12 bench fixture: three notations, same values, files round-trip", () => {
  const values = COL_VARIANTS.map((variant) => {
    const text = benchText(200, variant);
    const doc = new Y.Doc();
    textToDoc(text, doc);
    expect(docToText(doc)).toBe(text);
    const id = sheetIds(doc)[0] as string;
    const view = new SheetView(doc, id);
    const engine = new WorkbookEngine(doc);
    return view.rowIds.map((row) => [engine.value(id, "totaal", row), engine.value(id, "incl", row)]);
  });
  expect(values[1]).toEqual(values[0]);
  expect(values[2]).toEqual(values[0]);
  expect(values[0]?.[200]?.[0]).toBeGreaterThan(0);
});
