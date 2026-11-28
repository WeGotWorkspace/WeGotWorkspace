import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import ExcelJS from "exceljs";
import * as Y from "yjs";
import { WorkbookEngine } from "../src/sheets-core/engine/engine";
import { detectColumnFormula, sheetIds, SheetView, textToDoc } from "../src/sheets-core/model";
import { exportXlsx, importXlsx } from "../src/sheets-core/interop/xlsx-colformula";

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
const OUT = "results/spike-12/xlsx";
const SOFFICE = "/opt/homebrew/bin/soffice";

function open() {
  const doc = new Y.Doc();
  textToDoc(FILE, doc);
  return { doc, engine: new WorkbookEngine(doc) };
}

describe("spike 12: XLSX", () => {
  it("export (cells): one A1 formula per row with the engine's cached value; empty row and ' stay empty", async () => {
    const { doc, engine } = open();
    const { buffer, stats } = await exportXlsx(doc, engine, "cells");
    expect(stats).toEqual({ formulaCells: 9, columnFormulas: 2, exceptions: 2 });
    mkdirSync(OUT, { recursive: true });
    writeFileSync(`${OUT}/colformula-cells.xlsx`, Buffer.from(buffer));
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buffer);
    const ws = wb.getWorksheet("Sheet1") as ExcelJS.Worksheet;
    expect(ws.getCell("D2").value).toEqual({ formula: "B2*C2", result: 1.35 });
    expect((ws.getCell("E2").value as ExcelJS.CellFormulaValue).formula).toBe("D2*(1+BTW)");
    expect(ws.getCell("D4").value).toBeNull(); // §7.2 empty row: no formula
    expect(ws.getCell("D6").value).toBeNull(); // ' = deliberately blank
    expect(ws.getCell("D7").value).toEqual({ formula: "SUM(D2:D6)", result: expect.closeTo(6.72, 9) });
    expect((ws.getCell("E7").value as ExcelJS.CellFormulaValue).formula).toBe("D7*(1+BTW)");
  });

  it("export (table): an Excel table whose columns carry calculatedColumnFormula", async () => {
    const { doc, engine } = open();
    const { buffer } = await exportXlsx(doc, engine, "table");
    writeFileSync(`${OUT}/colformula-table.xlsx`, Buffer.from(buffer));
    const back = await importXlsx(buffer);
    expect(back.tableCalculated).toEqual(["totaal", "incl"]);
  });

  it("import: a column where every row has the same relative formula is offered as a column formula", async () => {
    const { doc, engine } = open();
    const { buffer } = await exportXlsx(doc, engine, "cells");
    const { text } = await importXlsx(buffer);
    expect(text).toContain("Appels,3,0.45,=aantal1*prijs1,=totaal1*(1+BTW)");
    const imported = new Y.Doc();
    textToDoc(text, imported);
    const id = sheetIds(imported)[0] as string;
    const view = new SheetView(imported, id);
    const totaal = detectColumnFormula({ doc: imported, id }, view.colIdByRef("totaal") as string, { minShare: 0.6 });
    expect(totaal.formula).toBe("=aantal*prijs");
    expect(totaal.matches).toBe(3);
    expect(totaal.exceptions.length).toBe(2); // Gratis (blank) and the SUM row
    const incl = detectColumnFormula({ doc: imported, id }, view.colIdByRef("incl") as string);
    expect(incl.formula).toBe("=totaal*(1+BTW)");
    expect(incl.exceptions).toEqual([]); // every non-empty row, the total row included
  });

  it.skipIf(!existsSync(SOFFICE))("LibreOffice recalculates both files (no cached values) to the engine's values", async () => {
    // LibreOffice shows cached values on load without recalculating, so this export has none.
    const { doc, engine } = open();
    for (const mode of ["cells", "table"] as const) {
      const { buffer } = await exportXlsx(doc, engine, mode, { cache: false });
      const dir = `${OUT}/lo-${mode}`;
      mkdirSync(dir, { recursive: true });
      writeFileSync(`${dir}/nocache-${mode}.xlsx`, Buffer.from(buffer));
      execFileSync(SOFFICE, ["--headless", "--calc", "--convert-to", "csv", "--outdir", dir, `${dir}/nocache-${mode}.xlsx`], { stdio: "ignore", timeout: 120_000 });
      const csv = readFileSync(`${dir}/nocache-${mode}.csv`, "utf8").trim().split("\n");
      expect(csv[1]).toBe("Appels,3,0.45,1.35,1.6335");
      expect(csv[3]).toBe(",,,,");
      expect(csv[5]).toBe("Gratis,1,0,,0");
      expect(csv[6]).toBe("Totaal,,,6.72,8.1312");
    }
  });
});
