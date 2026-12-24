import ExcelJS from "exceljs";
import { describe, expect, test } from "vitest";
import * as Y from "yjs";
import { textToDoc } from "../model/file";
import { docToXlsx } from "./export";
import { importSpreadsheet } from "./import";
import type { ExcelFormats } from "./import-cond-format";

const FILE = `---
title: t
columns:
  - ref: score
    type: number
    style:
      fill: 'IF(@score > 10, "#ea9999", IF(@score < 0, "#b6d7a8"))'
      color: IF(@score < 0, "#cc0000")
  - ref: note
    style:
      fill: IF(@note = @score, "#ffe599")
---
score,note
-1,a
20,b
`;

describe("xlsx export of conditional formatting", () => {
  test("preset rules become Excel rules over the data rows; a custom formula is reported", async () => {
    const doc = new Y.Doc();
    textToDoc(FILE, doc);
    const { bytes, issues } = await docToXlsx(doc);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(bytes as unknown as ArrayBuffer);
    const ws = wb.worksheets[0] as ExcelJS.Worksheet;
    const formats = (ws as unknown as ExcelFormats).conditionalFormattings ?? [];
    expect(formats).toHaveLength(1);
    expect(formats[0]?.ref).toBe("A2:A3");
    const rules = formats[0]?.rules ?? [];
    expect(rules.map((r) => r.formulae?.[0])).toEqual(["A2>10", "A2<0"]);
    expect(issues.map((i) => i.what).join("\n")).toMatch(/B: 1 conditional formatting rule/);
    // One Excel rule carries the fill and the text colour of the same condition.
    const style = rules[1]?.style as { fill?: unknown; font?: { color?: unknown } };
    expect(style.fill).toBeTruthy();
    expect(style.font?.color).toBeTruthy();
  });

  test("text style marks go out as bold, italic, underline and strike; valid/invalid are reported", async () => {
    const doc = new Y.Doc();
    textToDoc(
      `---
title: t
columns:
  - ref: score
    type: number
    style:
      bold: IF(@score < 0, TRUE())
      strikethrough: IF(@score < 0, TRUE())
      italic: IF(@score = 5, TRUE())
      fill: IF(INVALID(@score), "#ff0000")
---
score
-1
5
`,
      doc,
    );
    const { bytes, issues } = await docToXlsx(doc);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(bytes as unknown as ArrayBuffer);
    const formats = (wb.worksheets[0] as unknown as ExcelFormats).conditionalFormattings ?? [];
    const rules = formats[0]?.rules ?? [];
    expect(rules.map((r) => r.formulae?.[0])).toEqual(["A2<0", "A2=5"]);
    const font = rules[0]?.style as { font?: { bold?: boolean; strike?: boolean } };
    expect(font.font).toMatchObject({ bold: true, strike: true });
    expect(issues.map((i) => i.what).join("\n")).toMatch(/1 conditional formatting rule/);
  });
});

describe("xlsx export of strikethrough", () => {
  test("a column's strikethrough is the font's strike", async () => {
    const doc = new Y.Doc();
    textToDoc(
      "---\ntitle: t\ncolumns:\n  - ref: a\n    style:\n      strikethrough: true\n---\na\nx\n",
      doc,
    );
    const { bytes } = await docToXlsx(doc);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(bytes as unknown as ArrayBuffer);
    expect((wb.worksheets[0] as ExcelJS.Worksheet).getCell("A2").font?.strike).toBe(true);
  });
});

describe("xlsx import of conditional formatting", () => {
  test("everyday Excel rules on a column are kept; others are in the report", async () => {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet("Blad1");
    ws.addRows([
      ["naam", "score"],
      ["a", 5],
      ["b", -3],
      ["c", 12],
    ]);
    ws.addConditionalFormatting({
      ref: "B2:B4",
      rules: [
        {
          type: "cellIs",
          operator: "greaterThan",
          formulae: [10],
          priority: 1,
          style: { fill: { type: "pattern", pattern: "solid", bgColor: { argb: "FFEA9999" } } },
        },
        {
          type: "cellIs",
          operator: "lessThan",
          formulae: [0],
          priority: 2,
          style: { font: { color: { argb: "FFCC0000" } } },
        },
      ],
    });
    ws.addConditionalFormatting({
      ref: "A2:B2",
      rules: [
        {
          type: "colorScale",
          priority: 3,
          cfvo: [{ type: "min" }, { type: "max" }],
          color: [{ argb: "FFFF0000" }, { argb: "FF00FF00" }],
        },
      ],
    });
    const buffer = new Uint8Array((await wb.xlsx.writeBuffer()) as ArrayBuffer);
    const bytes = buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
    const { text, report } = await importSpreadsheet(bytes, "cf.xlsx");
    expect(text).toContain('fill: IF(@score > 10, "#ea9999")');
    expect(text).toContain('color: IF(@score < 0, "#cc0000")');
    expect(text).not.toContain("bold:");
    expect(report.items.map((i) => i.what).join("\n")).toMatch(/conditional format.*A2:B2/i);
  });
});

describe("xlsx export of a chain's fallback", () => {
  test("the trailing colour and TRUE() are the plain style of the cells no rule matches", async () => {
    const doc = new Y.Doc();
    textToDoc(
      `---
title: t
columns:
  - ref: score
    type: number
    style:
      fill: 'IF(@score < 0, "#cc0000", "#fff3cd")'
      bold: IF(@score < 0, TRUE(), TRUE())
---
score
-1
5
`,
      doc,
    );
    const { bytes } = await docToXlsx(doc);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(bytes as unknown as ArrayBuffer);
    const ws = wb.worksheets[0] as ExcelJS.Worksheet;
    for (const at of ["A2", "A3"]) {
      expect(ws.getCell(at).font?.bold).toBe(true);
      expect(JSON.stringify(ws.getCell(at).fill)).toMatch(/FFF3CD/i);
    }
  });
});

const load = async (build: (ws: ExcelJS.Worksheet) => void) => {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("Blad1");
  ws.addRows([
    ["naam", "score"],
    ["a", 5],
    ["b", -3],
    ["c", 12],
  ]);
  build(ws);
  const buffer = new Uint8Array((await wb.xlsx.writeBuffer()) as ArrayBuffer);
  return importSpreadsheet(
    buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength),
    "cf.xlsx",
  );
};
const red = { fill: { type: "pattern", pattern: "solid", bgColor: { argb: "FFEA9999" } } } as const;

describe("xlsx import of conditional formatting, round trips and ranges", () => {
  test("an exported workbook comes back with greater, contains and duplicates", async () => {
    const doc = new Y.Doc();
    textToDoc(
      `---
title: t
columns:
  - ref: score
    type: number
    style:
      fill: 'IF(@score > 10, "#ea9999", IF(AND(LEN(@score) > 0, COUNTIF(score, @score) > 1), "#b6d7a8"))'
  - ref: note
    style:
      fill: 'IF(ISNUMBER(SEARCH("x", @note)), "#ffe599")'
      color: IF(@note = "q", "#cc0000")
---
score,note
1,ax
1,q
20,b
`,
      doc,
    );
    const { bytes } = await docToXlsx(doc);
    const { text, report } = await importSpreadsheet(
      bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
      "rt.xlsx",
    );
    expect(text).toContain("@score > 10");
    expect(text).toContain("COUNTIF(score, @score) > 1");
    expect(text).toContain('ISNUMBER(SEARCH("x", @note))');
    expect(text).toContain('@note = "q"');
    expect(report.items.map((i) => i.what).join("\n")).not.toMatch(/conditional format/i);
  });

  test("containsBlanks and containsText (words only in the formula) are kept", async () => {
    const { text } = await load((ws) => {
      ws.addConditionalFormatting({
        ref: "B2:B4",
        rules: [
          { type: "containsText", operator: "containsBlanks", priority: 1, style: red },
          {
            type: "containsText",
            operator: "containsText",
            text: "x",
            formulae: ['NOT(ISERROR(SEARCH("x",B2)))'],
            priority: 2,
            style: red,
          },
        ],
      } as never);
    });
    expect(text).toContain("LEN(@score) = 0");
    expect(text).toContain('SEARCH("x", @score)');
  });

  test("a single-cell or header-only range is reported, B:B is kept", async () => {
    const { text, report } = await load((ws) => {
      for (const ref of ["B2:B2", "B1:B1"])
        ws.addConditionalFormatting({
          ref,
          rules: [
            { type: "cellIs", operator: "greaterThan", formulae: [10], priority: 1, style: red },
          ],
        } as never);
      ws.addConditionalFormatting({
        ref: "B:B",
        rules: [{ type: "cellIs", operator: "lessThan", formulae: [0], priority: 2, style: red }],
      } as never);
    });
    expect(text).not.toContain("@score > 10");
    expect(text).toContain("@score < 0");
    expect(report.items.filter((i) => /conditional format/i.test(i.what))).toHaveLength(2);
  });

  test("the lowest priority number stays the first match", async () => {
    const { text } = await load((ws) => {
      ws.addConditionalFormatting({
        ref: "B2:B4",
        rules: [
          { type: "cellIs", operator: "lessThan", formulae: [0], priority: 5, style: red },
          { type: "cellIs", operator: "greaterThan", formulae: [10], priority: 1, style: red },
        ],
      } as never);
    });
    expect(text).toMatch(/IF\(@score > 10, "#ea9999", IF\(@score < 0/);
  });
});
