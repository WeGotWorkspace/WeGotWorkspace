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

describe("addresses that name no data cell (spec §3.6)", () => {
  const body = "---\nheader: true\ncolumns:\n  - ref: prijs\n  - ref: b\ncells:\n";
  const rows = "---\nprijs,b\n1,2\n3,4\n";
  const entry = (at: string) => `  ${at}:\n    style:\n      wrap: true\n`;
  const wrapped = (s: ReturnType<typeof open>) =>
    Object.values((s.p.meta.get("_cellStyles") ?? {}) as Record<string, { wrap?: boolean }>).filter(
      (v) => v.wrap,
    ).length;

  it("keeps header, unknown and out-of-range entries as written and applies nothing", () => {
    const s = open(
      body + entry("prijs0") + entry("zz3") + entry("prijs99") + entry("prijs0:b0") + rows,
    );
    expect(wrapped(s)).toBe(0);
    const saved = docToText(s.doc);
    for (const at of ["prijs0", "zz3", "prijs99", "prijs0:b0"]) expect(saved).toContain(`${at}:`);
    expect(saved.match(/wrap: true/g)).toHaveLength(4);
  });

  it("matches refs without regard to case, and a bare column wraps every data row", () => {
    const s = open(body + entry("Prijs2") + entry("b") + rows);
    expect(wrapped(s)).toBe(3);
    const saved = docToText(s.doc);
    expect(saved).toMatch(/prijs2:/);
    expect(saved).toMatch(/b1:/);
  });
});

describe("address edge cases", () => {
  const rows = "---\nq,q1\n1,2\n3,4\n";
  const head = "---\nheader: true\ncolumns:\n  - ref: q\n  - ref: q1\ncells:\n";
  const styles = (s: ReturnType<typeof open>) =>
    Object.keys((s.p.meta.get("_cellStyles") ?? {}) as Record<string, unknown>);

  it("the longest column ref wins: q12 is column q1 row 2, q1 is the whole column q1", () => {
    const s = open(`${head}  q12:\n    style:\n      wrap: true\n${rows}`);
    expect(styles(s)).toEqual([`${s.rows[1]}:${s.cols[1]}`]);
    const whole = open(`${head}  q1:\n    style:\n      wrap: true\n${rows}`);
    expect(styles(whole).sort()).toEqual(
      [`${whole.rows[0]}:${whole.cols[1]}`, `${whole.rows[1]}:${whole.cols[1]}`].sort(),
    );
  });

  it("a range with a bare column on one end only is kept as written", () => {
    const s = open(`${head}  "q:q12":\n    style:\n      wrap: true\n${rows}`);
    expect(styles(s)).toEqual([]);
    expect(docToText(s.doc)).toContain("q:q12");
  });
});

describe("$ in addresses", () => {
  it("keeps a $ inside a quoted ref and ignores absolute markers outside quotes", () => {
    const text = `---
header: true
columns:
  - ref: "Amount ($)"
  - ref: prijs
cells:
  "'Amount ($)'1":
    style:
      wrap: true
  prijs$2:
    style:
      wrap: true
  $prijs$1:
    style:
      wrap: true
---
"Amount ($)",prijs
1,2
3,4
`;
    const s = open(text);
    const styles = s.p.meta.get("_cellStyles") as Record<string, { wrap?: boolean }>;
    expect(styles[`${s.rows[0]}:${s.cols[0]}`]?.wrap).toBe(true);
    expect(styles[`${s.rows[1]}:${s.cols[1]}`]?.wrap).toBe(true);
    expect(styles[`${s.rows[0]}:${s.cols[1]}`]?.wrap).toBe(true);
    expect(docToText(s.doc)).toMatch(/'Amount \(\$\)'1/);
  });
});
