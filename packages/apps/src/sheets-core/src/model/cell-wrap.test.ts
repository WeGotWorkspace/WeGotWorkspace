import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { docToText, textToDoc } from "./file";
import { setCellStyles } from "./ops";
import { applySourceText } from "./source-apply";
import { resolveOrder } from "./order";
import { partsOf, sheetIds, sheetsOf } from "./workbook";

const TEXT = `---
header: true
columns:
  - ref: a
  - ref: b
    style:
      wrap: true
cells:
  a2:
    style:
      wrap: true
  b3:
    style:
      wrap: false
      bold: true
---
a,b
x,1
y,2
z,3
`;

function open(text: string) {
  const doc = new Y.Doc();
  textToDoc(text, doc);
  const id = sheetIds(doc)[0] as string;
  const p = partsOf(sheetsOf(doc).get(id) as Y.Map<unknown>);
  return {
    doc,
    id,
    p,
    rows: resolveOrder(p.rowOrder.toArray(), p.rowData),
    cols: resolveOrder(p.colOrder.toArray(), p.colData),
  };
}

describe("single-cell wrap in the file (spec §3.7)", () => {
  it("reads cells.<address>.style.wrap by row id, true and false", () => {
    const s = open(TEXT);
    const styles = s.p.meta.get("_cellStyles") as Record<string, { wrap?: boolean }>;
    expect(styles[`${s.rows[1]}:${s.cols[0]}`]?.wrap).toBe(true);
    expect(styles[`${s.rows[2]}:${s.cols[1]}`]?.wrap).toBe(false);
  });

  it("writes it back, keeps the other fields of the override, and survives a reload", () => {
    const s = open(TEXT);
    const saved = docToText(s.doc);
    expect(saved).toMatch(/a2:\n\s+style:\n\s+wrap: true/);
    expect(saved).toMatch(/b3:\n\s+style:\n\s+bold: true\n\s+wrap: false/);
    const again = open(saved);
    expect(docToText(again.doc)).toBe(saved);
  });

  it("follows its row when the row moves, and drops out with the row", () => {
    const s = open(TEXT);
    s.p.rowOrder.insert(0, ["new-row"]);
    s.p.rowData.set("new-row", new Y.Map<string>());
    expect(docToText(s.doc)).toMatch(/a3:\n\s+style:\n\s+wrap: true/);
    s.p.rowOrder.delete(1, 1);
    expect(docToText(s.doc)).not.toMatch(/a3:/);
  });

  it("a wrap set in the grid is saved as a cell override and removed again", () => {
    const s = open("---\nheader: true\n---\na\nx\ny\n");
    const sheet = { doc: s.doc, id: s.id };
    setCellStyles(sheet, [{ rowId: s.rows[1] as string, colId: s.cols[0] as string }], {
      wrap: true,
    });
    expect(docToText(s.doc)).toMatch(/a2:\n\s+style:\n\s+wrap: true/);
    setCellStyles(sheet, [{ rowId: s.rows[1] as string, colId: s.cols[0] as string }], {
      wrap: undefined,
    });
    expect(docToText(s.doc)).not.toContain("cells:");
  });

  it("the Source view applies a changed or removed cell wrap", () => {
    const s = open(TEXT);
    const text = docToText(s.doc);
    expect(applySourceText(s.doc, text.replace(/a2:/, "a1:"))).toEqual({ ok: true });
    const styles = s.p.meta.get("_cellStyles") as Record<string, { wrap?: boolean }>;
    expect(styles[`${s.rows[0]}:${s.cols[0]}`]?.wrap).toBe(true);
    expect(styles[`${s.rows[1]}:${s.cols[0]}`]?.wrap).toBeUndefined();
    const cleared = text.replace(/cells:[\s\S]*?\n---/, "---");
    expect(applySourceText(s.doc, cleared)).toEqual({ ok: true });
    expect(docToText(s.doc)).not.toContain("cells:");
  });
});
