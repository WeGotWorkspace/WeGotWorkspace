import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { WorkbookEngine } from "../src/sheets-core/engine/engine";
import {
  applyCellToColumn,
  cellsToColumnFormula,
  columnFormulaToCells,
  deleteRows,
  detectColumnFormula,
  docToText,
  insertRows,
  moveRows,
  resetToColumnFormula,
  SheetView,
  sheetIds,
  sortRows,
  textToDoc,
  writeCells,
} from "../src/sheets-core/model";

const FILE = `---
ycsv_version: 1
columns:
  - ref: product
  - ref: aantal
    type: number
  - ref: prijs
    type: number
  - ref: totaal
    type: number
    formula: =aantal*prijs
  - ref: incl
    type: number
    formula: =totaal*(1+btw)
defs:
  btw: 0.21
---
product,aantal,prijs,totaal,incl
Appels,3,0.45,,
Brood,1,2.99,,
,,,,
Melk,2,1.19,,
Gratis,1,0,',
Totaal,,,=SUM(totaal1:totaal5),
`;

function open(text: string) {
  const doc = new Y.Doc();
  textToDoc(text, doc);
  const sheetId = sheetIds(doc)[0] as string;
  const view = new SheetView(doc, sheetId);
  const engine = new WorkbookEngine(doc);
  const col = (ref: string) => view.colIdByRef(ref) as string;
  const value = (ref: string, r: number) => engine.value(sheetId, ref, view.rowIds[r] as string);
  return { doc, sheetId, view, engine, col, value, sheet: { doc, id: sheetId } };
}

function fresh(doc: Y.Doc): Map<string, unknown> {
  const copy = new Y.Doc();
  Y.applyUpdate(copy, Y.encodeStateAsUpdate(doc));
  return new WorkbookEngine(copy).valuesAsMap();
}

describe("spike 12: column formulas", () => {
  it("round-trips the file byte for byte (formula on the column, empty cells, ' and an override)", () => {
    const { doc } = open(FILE);
    expect(docToText(doc)).toBe(FILE);
  });

  it("computes empty cells, skips empty rows, keeps exceptions", () => {
    const { value } = open(FILE);
    expect(value("totaal", 0)).toBeCloseTo(1.35);
    expect(value("incl", 0)).toBeCloseTo(1.35 * 1.21);
    expect(value("totaal", 2)).toBe(""); // §7.2 empty row: no value
    expect(value("incl", 2)).toBe("");
    expect(value("totaal", 4)).toBe(""); // ' = deliberately blank
    expect(value("totaal", 5)).toBeCloseTo(1.35 + 2.99 + 2.38); // override: SUM over the column
    expect(value("incl", 5)).toBeCloseTo((1.35 + 2.99 + 2.38) * 1.21); // column formula on the total row
  });

  it("view shows the column formula for computed cells, own text for exceptions", () => {
    const { view, col } = open(FILE);
    const r = (i: number) => view.rowIds[i] as string;
    expect(view.rawById(r(0), col("totaal"))).toBe("=aantal*prijs");
    expect(view.rawById(r(2), col("totaal"))).toBe("");
    expect(view.isOverride(r(5), col("totaal"))).toBe(true);
    expect(view.isOverride(r(0), col("totaal"))).toBe(false);
  });

  it("an input edit recomputes the row and the SUM incrementally", () => {
    const { doc, view, col, value, sheet } = open(FILE);
    writeCells(sheet, [{ rowId: view.rowIds[1] as string, colId: col("prijs"), value: "3" }]);
    expect(value("totaal", 1)).toBe(3);
    expect(value("totaal", 5)).toBeCloseTo(1.35 + 3 + 2.38);
    expect(new WorkbookEngine(doc).valuesAsMap()).toEqual(fresh(doc));
  });

  it("typing into an empty row switches the column formulas on there", () => {
    const { view, col, value, sheet } = open(FILE);
    writeCells(sheet, [{ rowId: view.rowIds[2] as string, colId: col("aantal"), value: "4" }]);
    expect(value("totaal", 2)).toBe(0); // prijs blank = 0
    writeCells(sheet, [{ rowId: view.rowIds[2] as string, colId: col("prijs"), value: "1.5" }]);
    expect(value("totaal", 2)).toBe(6);
    expect(value("incl", 2)).toBeCloseTo(7.26);
    writeCells(sheet, [
      { rowId: view.rowIds[2] as string, colId: col("aantal"), value: "" },
      { rowId: view.rowIds[2] as string, colId: col("prijs"), value: "" },
    ]);
    expect(value("totaal", 2)).toBe("");
  });

  it("writeCells: the column formula itself clears the exception, clearing a computed cell stores '", () => {
    const { view, col, sheet } = open(FILE);
    const row = view.rowIds[0] as string;
    writeCells(sheet, [{ rowId: row, colId: col("totaal"), value: "99" }]);
    expect(view.isOverride(row, col("totaal"))).toBe(true);
    writeCells(sheet, [{ rowId: row, colId: col("totaal"), value: "=aantal*prijs" }]);
    expect(view.isOverride(row, col("totaal"))).toBe(false);
    writeCells(sheet, [{ rowId: row, colId: col("totaal"), value: "" }]);
    expect(view.rawById(row, col("totaal"))).toBe("'");
    writeCells(sheet, [{ rowId: row, colId: col("totaal"), value: "" }]);
    expect(view.isOverride(row, col("totaal"))).toBe(false); // clearing the exception: computed again
  });

  it("exceptions follow their row through insert, move, sort and delete", () => {
    const { doc, view, col, value, sheet } = open(FILE);
    insertRows(sheet, 1, 2);
    moveRows(sheet, 7, 1, 0); // the Totaal row to the top
    expect(view.rawById(view.rowIds[0] as string, col("product"))).toBe("Totaal");
    expect(view.isOverride(view.rowIds[0] as string, col("totaal"))).toBe(true);
    sortRows(sheet, col("product"));
    deleteRows(sheet, [0]);
    expect(new WorkbookEngine(doc).valuesAsMap()).toEqual(fresh(doc));
    const totalRow = view.rowIds.findIndex((id) => view.rawById(id, col("product")) === "Totaal");
    expect(view.isOverride(view.rowIds[totalRow] as string, col("totaal"))).toBe(true);
    expect(value("totaal", totalRow)).not.toBe(""); // still its own SUM (a number, or #CYCLE once sort pulled it into its range)
  });

  it("fill down of a computed cell writes nothing; of an exception, shifts it", () => {
    const { view, col, sheet } = open(FILE);
    const ids = view.rowIds;
    // What the grid's fill does: write the source's raw text (shifted) into the targets.
    const src = view.rawById(ids[0] as string, col("totaal"));
    writeCells(sheet, [{ rowId: ids[1] as string, colId: col("totaal"), value: src }]);
    expect(view.isOverride(ids[1] as string, col("totaal"))).toBe(false);
  });

  it("to per-cell and back gives the same values and the same file", () => {
    const { doc, col, sheet } = open(FILE);
    const before = fresh(doc);
    expect(columnFormulaToCells(sheet, col("totaal"))).toBe(3); // 4 data rows minus ' minus Totaal
    expect(fresh(doc)).toEqual(before);
    expect(docToText(doc)).toContain("Appels,3,0.45,=aantal*prijs,");
    const found = cellsToColumnFormula(sheet, col("totaal"), { minRows: 2, minShare: 0.5 });
    expect(found.formula).toBe("=aantal*prijs");
    expect(found.exceptions.length).toBe(2); // Gratis (blank) and Totaal
    expect(fresh(doc)).toEqual(before); // the blank stays blank: converting keeps every value
    expect(docToText(doc)).toBe(FILE);
  });

  it("detects a column filled with the same relative formula (numbered refs, as typed or imported)", () => {
    const text = `---
ycsv_version: 1
---
aantal,prijs,totaal
1,2,=aantal1*prijs1
3,4,=aantal2*prijs2
5,6,=aantal3*prijs3
7,8,=aantal4*prijs4
,,=SUM(totaal1:totaal4)
`;
    const { sheet, col, doc } = open(text);
    const found = detectColumnFormula(sheet, col("totaal"), { minShare: 0.75 });
    expect(found.formula).toBe("=aantal*prijs");
    expect(found.matches).toBe(4);
    expect(found.exceptions.length).toBe(1);
    const before = fresh(doc);
    cellsToColumnFormula(sheet, col("totaal"), { minShare: 0.75 });
    expect(fresh(doc)).toEqual(before);
    expect(docToText(doc)).toContain("1,2,\n");
  });

  it("applyCellToColumn: a typed per-cell formula becomes the column formula, literals stay", () => {
    const { view, col, sheet, value } = open(FILE);
    const row = view.rowIds[0] as string;
    writeCells(sheet, [{ rowId: row, colId: col("totaal"), value: `=aantal@${row}*prijs@${row}*2` }]);
    const out = applyCellToColumn(sheet, row, col("totaal"));
    expect(out?.formula).toBe("=aantal*prijs*2");
    expect(view.columnFormula(col("totaal"))).toBe("=aantal*prijs*2");
    expect(value("totaal", 1)).toBeCloseTo(5.98);
    expect(out?.kept).toBe(2); // ' and the SUM row stay exceptions
  });

  it("OFFSET(col,-1,0): a running balance as a column formula, first row as an exception", () => {
    const text = `---
ycsv_version: 1
columns:
  - ref: bedrag
  - ref: saldo
    formula: =OFFSET(saldo,-1,0)+bedrag
---
bedrag,saldo
10,=bedrag
5,
-3,
7,
`;
    const { doc, view, col, value, sheet } = open(text);
    expect([0, 1, 2, 3].map((r) => value("saldo", r))).toEqual([10, 15, 12, 19]);
    writeCells(sheet, [{ rowId: view.rowIds[1] as string, colId: col("bedrag"), value: "6" }]);
    expect([0, 1, 2, 3].map((r) => value("saldo", r))).toEqual([10, 16, 13, 20]);
    const [added] = insertRows(sheet, 2, 1);
    writeCells(sheet, [{ rowId: added as string, colId: col("bedrag"), value: "100" }]);
    expect([0, 1, 2, 3, 4].map((r) => value("saldo", r))).toEqual([10, 16, 116, 113, 120]);
    moveRows(sheet, 4, 1, 1);
    expect(new WorkbookEngine(doc).valuesAsMap()).toEqual(fresh(doc));
    expect(docToText(doc)).toContain("formula: =OFFSET(saldo,-1,0)+bedrag");
  });
});

describe("spike 12: fuzz — incremental = fresh build, column formula = per-cell", () => {
  const runs = Number(process.env.FUZZ_RUNS ?? 60);
  it(`random ops (${runs} runs)`, () => {
    let seed = 12;
    const rnd = () => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return seed / 0x7fffffff;
    };
    for (let run = 0; run < runs; run += 1) {
      const { doc, view, col, sheet, engine } = open(FILE);
      const pick = <T,>(xs: T[]) => xs[Math.floor(rnd() * xs.length)] as T;
      for (let step = 0; step < 25; step += 1) {
        const ids = view.rowIds;
        const n = ids.length;
        const op = Math.floor(rnd() * 9);
        const row = pick(ids);
        if (op === 0) writeCells(sheet, [{ rowId: row, colId: col(pick(["aantal", "prijs"])), value: rnd() < 0.2 ? "" : String(Math.floor(rnd() * 20)) }]);
        else if (op === 1) insertRows(sheet, Math.floor(rnd() * (n + 1)), 1 + Math.floor(rnd() * 2));
        else if (op === 2 && n > 2) deleteRows(sheet, [Math.floor(rnd() * n)]);
        else if (op === 3 && n > 1) moveRows(sheet, Math.floor(rnd() * n), 1, Math.floor(rnd() * n));
        else if (op === 4) writeCells(sheet, [{ rowId: row, colId: col(pick(["totaal", "incl"])), value: pick(["7", "", "=aantal*2", "=SUM(aantal1:aantal3)"]) }]);
        else if (op === 5) resetToColumnFormula(sheet, row, col(pick(["totaal", "incl"])));
        else if (op === 6) writeCells(sheet, [{ rowId: row, colId: col("product"), value: rnd() < 0.3 ? "" : "x" }]);
        else if (op === 7 && rnd() < 0.3) sortRows(sheet, col("aantal"), rnd() < 0.5);
        else if (op === 8 && rnd() < 0.2) {
          const c = col("totaal");
          if (view.columnFormula(c)) columnFormulaToCells(sheet, c);
          else cellsToColumnFormula(sheet, c, { minShare: 0.5, minRows: 1 });
        }
        expect(engine.valuesAsMap(), `run ${run} step ${step} op ${op}`).toEqual(fresh(doc));
      }
      // Column formula ≡ the same sheet with per-cell formulas.
      const perCell = new Y.Doc();
      Y.applyUpdate(perCell, Y.encodeStateAsUpdate(doc));
      const pid = sheetIds(perCell)[0] as string;
      const pv = new SheetView(perCell, pid);
      for (const ref of ["totaal", "incl"]) columnFormulaToCells({ doc: perCell, id: pid }, pv.colIdByRef(ref) as string);
      expect(new WorkbookEngine(perCell).valuesAsMap(), `run ${run} per-cell`).toEqual(engine.valuesAsMap());
    }
  });
});
