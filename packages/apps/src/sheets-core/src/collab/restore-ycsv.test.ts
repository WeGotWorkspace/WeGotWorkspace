import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { VERSION_RESTORE_ORIGIN } from "@/lib/versions/types";
import { docToText } from "../model/file";
import { writeCells } from "../model/ops";
import { resolveOrder } from "../model/order";
import { partsOf, sheetIds, sheetsOf } from "../model/workbook";
import { restoreWorkbookToText } from "./restore-ycsv";
import { seedYcsv } from "./shape";
import { createSheetUndoManager } from "./undo";

const raw = (rows: string[]) => ["---", "ycsv_version: 1", "---", "a,b", ...rows].join("\n") + "\n";

function first(doc: Y.Doc) {
  const id = sheetIds(doc)[0] as string;
  const parts = partsOf(sheetsOf(doc).get(id) as Y.Map<unknown>);
  return {
    ref: { doc, id },
    parts,
    rows: () => resolveOrder(parts.rowOrder.toArray(), parts.rowData),
  };
}

/** The file text as the codec writes it. */
function text(rows: string[]): string {
  const d = new Y.Doc();
  seedYcsv(d, raw(rows), { origin: "seed" });
  return docToText(d);
}

describe("restoreWorkbookToText", () => {
  it("keeps row ids by content, so an offline cell edit survives", () => {
    const doc = new Y.Doc();
    seedYcsv(doc, text(["x1,y1", "x2,y2", "x3,y3"]), { origin: "seed" });
    const offline = new Y.Doc();
    Y.applyUpdate(offline, Y.encodeStateAsUpdate(doc));
    const o = first(offline);
    const cols = resolveOrder(o.parts.colOrder.toArray(), o.parts.colData);
    writeCells(o.ref, [{ rowId: o.rows()[2] as string, colId: cols[1] as string, value: "typed" }]);
    // Restore a version without the first row and with the second edited.
    doc.transact(
      () => void restoreWorkbookToText(doc, text(["x2,old", "x3,y3"])),
      VERSION_RESTORE_ORIGIN,
    );
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(offline));
    expect(docToText(doc)).toBe(text(["x2,old", "x3,typed"]));
  });

  it("is one undo step for the restorer, and mints the same ids from the same salt", () => {
    const doc = new Y.Doc();
    seedYcsv(doc, text(["x1,y1"]), { origin: "seed" });
    const undo = createSheetUndoManager(doc);
    doc.transact(
      () => void restoreWorkbookToText(doc, text(["n1,n2", "x1,y1"])),
      VERSION_RESTORE_ORIGIN,
    );
    expect(docToText(doc)).toBe(text(["n1,n2", "x1,y1"]));
    undo.undo();
    expect(docToText(doc)).toBe(text(["x1,y1"]));
    const state = Y.encodeStateAsUpdate(doc);
    const ids = () => {
      const d = new Y.Doc();
      Y.applyUpdate(d, state);
      restoreWorkbookToText(d, text(["n1,n2", "x1,y1"]), { idSalt: "s" });
      return first(d).rows();
    };
    expect(ids()).toEqual(ids());
  });

  it("matches a formula row by its file form, so its id survives", () => {
    const rows = ["1,=a1*2", "2,=a2*2", "3,=a3*2"];
    const doc = new Y.Doc();
    seedYcsv(doc, text(rows), { origin: "seed" });
    const before = first(doc).rows();
    doc.transact(() => void restoreWorkbookToText(doc, text(rows)), VERSION_RESTORE_ORIGIN);
    expect(first(doc).rows()).toEqual(before);
    expect(docToText(doc)).toBe(text(rows));
  });

  it("restores a sheet of several thousand rows that all differ in one column", () => {
    const n = 4000;
    const make = (fill: string) =>
      Array.from({ length: n }, (_, i) => `k${i},${fill}${i % 7 === 0 ? i : ""}`);
    const doc = new Y.Doc();
    seedYcsv(doc, text(make("")), { origin: "seed" });
    const target = text(make("x"));
    const started = performance.now();
    doc.transact(() => void restoreWorkbookToText(doc, target), VERSION_RESTORE_ORIGIN);
    expect(performance.now() - started).toBeLessThan(20_000);
    expect(docToText(doc)).toBe(target);
    // Seeding and reading back dominate under coverage; the budget above times the restore.
  }, 60_000);

  it("restores a renumbered and regrouped 10,000-row sheet within a time budget", () => {
    const n = 10_000;
    const half = n / 2;
    const current = Array.from({ length: n }, (_, i) => `k${i},${i < half ? "A" : "B"}`);
    const target = [
      ...Array.from({ length: half }, (_, i) => `j${i},B`),
      ...Array.from({ length: half }, (_, i) => `j${half + i},A`),
    ];
    const doc = new Y.Doc();
    seedYcsv(doc, text(current), { origin: "seed" });
    const want = text(target);
    const started = performance.now();
    doc.transact(() => void restoreWorkbookToText(doc, want), VERSION_RESTORE_ORIGIN);
    // Coverage on CI runners takes 10–12 s here; the same room as the test above.
    expect(performance.now() - started).toBeLessThan(20_000);
    expect(docToText(doc)).toBe(want);
  }, 60_000);
});
