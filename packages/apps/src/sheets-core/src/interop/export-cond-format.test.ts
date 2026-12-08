import ExcelJS from "exceljs";
import { describe, expect, test } from "vitest";
import * as Y from "yjs";
import { textToDoc } from "../model/file";
import { docToXlsx } from "./export";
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
