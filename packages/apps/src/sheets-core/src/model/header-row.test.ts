import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { docToText, textToDoc } from "./file";
import { WorkbookEngine } from "../engine/engine";
import {
  firstRowHasFormula,
  firstRowToNames,
  hasColumnNames,
  headerIsOn,
  namesToFirstRow,
} from "./header-row";
import { resolveOrder } from "./order";
import { LOCAL, partsOf, sheetIds, sheetsOf } from "./workbook";

function open(text: string) {
  const doc = new Y.Doc();
  textToDoc(text, doc);
  const id = sheetIds(doc)[0] as string;
  const undo = new Y.UndoManager(sheetsOf(doc), { trackedOrigins: new Set([LOCAL]) });
  return { doc, id, sheet: { doc, id }, undo };
}

const body = (text: string) => text.split("---\n").at(-1);

/** What the engine shows for every formula cell of the first sheet, in reading order. */
function formulaResults(doc: Y.Doc): unknown[] {
  const id = sheetIds(doc)[0] as string;
  const p = partsOf(sheetsOf(doc).get(id) as Y.Map<unknown>);
  const engine = new WorkbookEngine(doc);
  const out: unknown[] = [];
  for (const rowId of resolveOrder(p.rowOrder.toArray(), p.rowData))
    for (const colId of resolveOrder(p.colOrder.toArray(), p.colData)) {
      if (!p.rowData.get(rowId)?.get(colId)?.startsWith("=")) continue;
      out.push(engine.value(id, String(p.colData.get(colId)?.get("ref")), rowId));
    }
  engine.destroy();
  return out;
}
const meta = (doc: Y.Doc, id: string) => partsOf(sheetsOf(doc).get(id) as Y.Map<unknown>).meta;

describe("header row switch (#2491)", () => {
  it("turns row 1 into column names; formulas keep pointing at the same cells", () => {
    const { doc, id, sheet } = open(
      [
        "---",
        "header: false",
        "---",
        "product,prijs,totaal",
        "thee,2,=B2*2",
        "koffie,3,=B3+B2",
        "",
      ].join("\n"),
    );
    expect(hasColumnNames(sheet)).toBe(false);
    firstRowToNames(sheet);
    const text = docToText(doc);
    expect(text).toContain("header: true");
    expect(body(text)).toBe("product,prijs,totaal\nthee,2,=prijs1*2\nkoffie,3,=prijs2+prijs1\n");
    expect(headerIsOn(meta(doc, id))).toBe(true);
  });

  it("refs to the old row 1 become header refs (row 0) and keep their results", () => {
    const { doc, sheet } = open(
      ["---", "header: false", "---", "jaar,2024", "x,=B1+1", "y,=SUM(B1:B2)", "z,=A1", ""].join(
        "\n",
      ),
    );
    // Results of the formula cells: x, y and z.
    expect(formulaResults(doc)).toEqual([2025, 4049, "jaar"]);
    firstRowToNames(sheet);
    expect(body(docToText(doc))).toBe(
      "jaar,2024\nx,='2024'0+1\ny,=SUM('2024'0:'2024'1)\nz,=jaar0\n",
    );
    expect(formulaResults(doc)).toEqual([2025, 4049, "jaar"]);
    // On → reload → off: the same cells, the same results.
    const reloaded = new Y.Doc();
    textToDoc(docToText(doc), reloaded);
    expect(formulaResults(reloaded)).toEqual([2025, 4049, "jaar"]);
    namesToFirstRow({ doc: reloaded, id: sheetIds(reloaded)[0] as string });
    expect(body(docToText(reloaded))).toBe("jaar,2024\nx,=B1+1\ny,=SUM(B1:B2)\nz,=A1\n");
    expect(formulaResults(reloaded)).toEqual([2025, 4049, "jaar"]);
  });

  it("a ref to an empty cell of row 1 still reads as empty", () => {
    const { doc, sheet } = open(["---", "header: false", "---", "naam,", "a,=B1+1", ""].join("\n"));
    firstRowToNames(sheet);
    // CSV quotes the cell `=""+1`.
    expect(body(docToText(doc))).toBe('naam,B\na,"=""""+1"\n');
  });

  it("refuses row 1 while it holds a formula: nothing is deleted", () => {
    const { doc, id, sheet } = open(
      ["---", "header: false", "---", "a,=1+1", "b,2", ""].join("\n"),
    );
    const before = docToText(doc);
    expect(firstRowHasFormula(sheet)).toBe(true);
    expect(firstRowToNames(sheet)).toBe(false);
    expect(docToText(doc)).toBe(before);
    expect(headerIsOn(meta(doc, id))).toBe(false);
  });

  it("duplicate and empty names: the later one is numbered, an empty one keeps its letter", () => {
    const { doc, sheet } = open(
      ["---", "header: false", "---", "omzet,,Omzet", "1,2,3", ""].join("\n"),
    );
    firstRowToNames(sheet);
    const text = docToText(doc);
    expect(body(text)).toBe("omzet,B,Omzet 2\n1,2,3\n");
  });

  it("turns column names into data row 1 and the columns back into letters", () => {
    const { doc, id, sheet } = open(
      ["---", "header: true", "---", "product,prijs", "thee,2", "koffie,=prijs1+1", ""].join("\n"),
    );
    expect(hasColumnNames(sheet)).toBe(true);
    namesToFirstRow(sheet);
    const text = docToText(doc);
    expect(text).toContain("header: false");
    expect(body(text)).toBe("product,prijs\nthee,2\nkoffie,=B2+1\n");
    expect(headerIsOn(meta(doc, id))).toBe(false);
  });

  it("a new sheet's letters are no names: switching off adds no row", () => {
    const { doc, sheet } = open(["---", "header: true", "---", "A,B", "1,2", ""].join("\n"));
    expect(hasColumnNames(sheet)).toBe(false);
    namesToFirstRow(sheet);
    expect(body(docToText(doc))).toBe("1,2\n");
  });

  it("swapped refs do not merge columns", () => {
    const { doc, sheet } = open(["---", "header: true", "---", "B,A", "1,=B1*10", ""].join("\n"));
    namesToFirstRow(sheet);
    // Column 1 was named B: its formula ref now says A, and A2 is the old row 1.
    expect(body(docToText(doc))).toBe("B,A\n1,=A2*10\n");
  });

  it("each switch is one undo step and round-trips both ways", () => {
    const original = [
      "---",
      "header: true",
      "---",
      "product,prijs",
      "thee,2",
      "koffie,=prijs1*3",
      "",
    ].join("\n");
    const { doc, sheet, undo } = open(original);
    const before = docToText(doc);
    namesToFirstRow(sheet);
    undo.undo();
    expect(docToText(doc)).toBe(before);
    namesToFirstRow(sheet);
    firstRowToNames(sheet);
    expect(body(docToText(doc))).toBe(body(before));
  });

  it("formulas on another sheet follow too", () => {
    const { doc, sheet } = open(
      [
        "---",
        "sheets:",
        "  - ref: p",
        "    header: false",
        "  - ref: q",
        "    header: false",
        "---",
        "naam,bedrag",
        "a,5",
        "---",
        "=p!B2*2",
        "",
      ].join("\n"),
    );
    firstRowToNames(sheet);
    expect(docToText(doc).split("---\n").at(-1)).toBe("=p!bedrag1*2\n");
  });
});
