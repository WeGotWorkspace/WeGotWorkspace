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
    expect(rules.map((r) => r.formulae?.[0])).toEqual(["A2>10", "A2<0", "A2<0"]);
    expect(issues.map((i) => i.what).join("\n")).toMatch(/B: 1 conditional formatting rule/);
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
    expect(report.items.map((i) => i.what).join("\n")).toMatch(/conditional format.*A2:B2/i);
  });
});
