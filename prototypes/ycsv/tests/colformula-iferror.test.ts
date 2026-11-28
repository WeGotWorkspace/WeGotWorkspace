import { expect, it } from "vitest";
import * as Y from "yjs";
import { WorkbookEngine } from "../src/sheets-core/engine/engine";
import { sheetIds, SheetView, textToDoc } from "../src/sheets-core/model";

it("spike 12: running balance without an exception: IFERROR(OFFSET(saldo,-1,0),0)+bedrag", () => {
  const doc = new Y.Doc();
  textToDoc(`---
ycsv_version: 1
columns:
  - ref: bedrag
  - ref: saldo
    formula: =IFERROR(OFFSET(saldo,-1,0),0)+bedrag
---
bedrag,saldo
10,
5,
-3,
`, doc);
  const id = sheetIds(doc)[0] as string;
  const view = new SheetView(doc, id);
  const engine = new WorkbookEngine(doc);
  expect(view.rowIds.map((r) => engine.value(id, "saldo", r))).toEqual([10, 15, 12]);
});
