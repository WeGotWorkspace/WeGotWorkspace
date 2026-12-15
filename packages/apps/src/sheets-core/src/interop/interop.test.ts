import { loadFixture } from "./__tests__/fixtures/load-fixture";
import { describe, expect, test } from "vitest";
import * as Y from "yjs";
import { refsThatMustBeQuoted } from "../model/id-refs";
import { docToText, docToYcsv, textToDoc } from "../model/file";
import { sheetIds } from "../model/workbook";
import { InThreadValues } from "../engine/host";
import { a1ToFileForm, openFormulaToA1, type ImportSheet } from "./a1";
import { docToXlsx, escapeCsvValue, excelSheetNames, sheetToCsv } from "./export";
import {
  canonicalNumber,
  cellText,
  convertBook,
  importSpreadsheet,
  readXlsx,
  type ImportReport,
} from "./import";

const sheet = (over: Partial<ImportSheet> & { refs: string[] }): ImportSheet => ({
  name: "Blad1",
  ref: "blad1",
  header: true,
  rows: 5,
  quoted: refsThatMustBeQuoted(over.refs),
  ...over,
});

const fixture = loadFixture;

const mismatches = (report: ImportReport) => report.items.filter((i) => i.kind === "mismatch");

describe("A1 → YCSV (import)", () => {
  const products = sheet({ refs: ["product", "prijs", "aantal", "Prijs incl. BTW", "q", "q1"] });
  const other = sheet({ name: "Mijn blad", ref: "mijn_blad", refs: ["a", "b"], rows: 3 });
  const ctx = { sheets: [products, other], self: 0, names: new Map(), row: 2 };
  const t = (f: string) => a1ToFileForm(f, ctx);

  test("header offset: A1 row 2 is data row 1", () => {
    expect(t("B2*C2").text).toBe("prijs1*aantal1");
    expect(t("$B$3+B$4").text).toBe("$prijs$2+prijs$3");
  });
  test("a range over every data row is the whole column; a partial range stays", () => {
    expect(t("SUM(B2:B6)").text).toBe("SUM(prijs)");
    expect(t("SUM(B2:B100)").text).toBe("SUM(prijs)");
    expect(t("SUM(B2:B5)").text).toBe("SUM(prijs1:prijs4)");
    expect(t("SUM(B:B)").text).toBe("SUM(prijs)");
    expect(t("SUM(B2:C6)").text).toBe("SUM(prijs:aantal)");
  });
  test("refs that are not identifiers, or clash with a prefix, are quoted", () => {
    expect(t("D2").text).toBe("'Prijs incl. BTW'1");
    expect(t("E2+F2").text).toBe("'q'1+'q1'1"); // §4.4 H2: ends in a digit
  });
  test("cross-sheet refs use the sheet ref", () => {
    expect(t("'Mijn blad'!B2").text).toBe("mijn_blad!b1");
    expect(t("SUM('Mijn blad'!A2:A4)").text).toBe("SUM(mijn_blad!a)");
  });
  test("strings, functions and _xlfn are kept", () => {
    expect(t('IF(B2>1,"B2",_xlfn.IFS(TRUE,1))').text).toBe('IF(prijs1>1,"B2",IFS(TRUE,1))');
  });
  test("[@col] is this row; implicit intersection falls back to the value", () => {
    expect(t("[@prijs]*[@aantal]").text).toBe("@prijs*@aantal");
    expect(t("@B2:B6").fallback).toBe(true);
  });
  test("losses are reported", () => {
    expect(t("B1").issues[0]?.what).toMatch(/header/);
    expect(t("B99").text).toBe("#REF!");
    // Error literals our grammar knows stay in the formula; others keep the cached value.
    expect(t("IFERROR(B2,#N/A)").fallback).toBe(false);
    expect(t("IFERROR(B2,#N/A)").text).toContain("#N/A");
    expect(t("IFERROR(B2,#NULL!)").fallback).toBe(true);
    expect(t("Nope!A2").issues[0]?.what).toMatch(/Nope/);
  });
  test("named ranges are written out", () => {
    const names = new Map([["tarief", "mijn_blad!b1"]]);
    expect(a1ToFileForm("B2*Tarief", { ...ctx, names }).text).toBe("prijs1*mijn_blad!b1");
  });
  test("OpenFormula (ODS) → A1", () => {
    expect(openFormulaToA1("of:=SUM([.B2:.B6];[$'Mijn blad'.A2])")).toBe(
      "SUM(B2:B6,'Mijn blad'!A2)",
    );
  });
});

describe("values", () => {
  test("numbers are canonical, typed-looking text is a literal", () => {
    expect(canonicalNumber(0.1 + 0.2)).toBe("0.3");
    expect(canonicalNumber(1e-7)).toBe("0.0000001");
    expect(cellText("007")).toBe("'007");
    expect(cellText("=x")).toBe("'=x");
    expect(cellText("true")).toBe("'true");
    expect(cellText(new Date(Date.UTC(2026, 0, 5)))).toBe("2026-01-05");
    expect(cellText(new Date(Date.UTC(1899, 11, 30, 9, 30)))).toBe("09:30:00");
    // Error values are formulas that give them (§7.7), never text.
    expect(cellText({ error: "#N/A" })).toBe("=NA()");
    expect(cellText({ error: "#DIV/0!" })).toBe("=#DIV/0!");
    expect(cellText({ error: "#SPILL!" })).toBe("=#VALUE!");
  });
});

describe("export", () => {
  const TEXT = [
    "---",
    "ycsv_version: 1",
    "defs:",
    "  btw: 0.21",
    "sheets:",
    "  - ref: producten",
    "    name: Producten",
    "    header: true",
    "    columns:",
    "      - ref: product",
    "      - ref: prijs",
    "        type: currency",
    "        currency: EUR",
    "      - ref: aantal",
    "        validate:",
    "          list: [1, 2, 3]",
    "      - ref: totaal",
    "  - ref: overzicht",
    "    header: true",
    "    columns:",
    "      - ref: wat",
    "      - ref: waarde",
    "---",
    "product,prijs,aantal,totaal",
    "Appels,0.45,6,=@prijs*@aantal",
    "Brood,2.99,2,=prijs2*aantal2*(1+btw)",
    "'=hack,1,1,=SUM(prijs)",
    "---",
    "wat,waarde",
    "omzet,=SUM(producten!totaal1:producten!totaal2)",
    "",
  ].join("\n");

  test("XLSX: A1 formulas with the header offset, whole columns as data ranges", async () => {
    const doc = new Y.Doc();
    textToDoc(TEXT, doc);
    const { bytes, issues } = await docToXlsx(doc);
    expect(issues).toEqual([]);
    const book = await readXlsx(bytes.buffer.slice(0) as ArrayBuffer);
    const formulas = book.sheets.map((s) =>
      s.grid.flat().flatMap((c) => (c?.formula ? [c.formula] : [])),
    );
    expect(formulas[0]).toEqual(["B2*C2", "B3*C3*(1+0.21)", "SUM(B2:B4)"]);
    expect(formulas[1]).toEqual(["SUM(Producten!D2:D3)"]);
    expect(book.sheets[0]?.grid[3]?.[0]?.value).toBe("=hack");
    expect(book.sheets[0]?.validations.get("C2")?.type).toBe("list");
  });

  test("XLSX keeps merged cells in the data rows and splits one over the names row", async () => {
    const doc = new Y.Doc();
    textToDoc(
      ["---", "ycsv_version: 1", "merges:", "  - a1:b2", "---", "a,b,c", "x,,1", ",,2", ""].join(
        "\n",
      ),
      doc,
    );
    const { bytes } = await docToXlsx(doc);
    const source = await readXlsx(bytes.buffer.slice(0) as ArrayBuffer);
    expect(source.sheets[0]?.merges).toEqual(["A2:B3"]);
    const back = convertBook(source, "x.xlsx");
    expect(back.text).toContain("merges:\n  - a1:b2\n");
    const over = convertBook(
      { ...source, sheets: [{ ...(source.sheets[0] as object), merges: ["A1:B2"] } as never] },
      "x.xlsx",
    );
    expect(over.text).not.toContain("merges");
    expect(over.report.items.map((i) => i.what).join("\n")).toMatch(/column names row were split/);
  });

  test("a merge reaching past the last filled cell is kept", async () => {
    const doc = new Y.Doc();
    textToDoc(["---", "ycsv_version: 1", "---", "a,b,c", "x,1,2", "y,3,4", ""].join("\n"), doc);
    const { bytes } = await docToXlsx(doc);
    const source = await readXlsx(bytes.buffer.slice(0) as ArrayBuffer);
    const sheet = source.sheets[0] as never as { grid: unknown[][]; merges: string[] };
    // Values only in column A (the merge's other cells are empty in a source), merge A2:C2.
    sheet.grid = [[{ value: "a" }], [{ value: "x" }], [{ value: "y" }]];
    sheet.merges = ["A2:C2"];
    const back = convertBook(source, "x.xlsx");
    expect(back.text).toMatch(/merges:\n {2}- a1:C1\n/);
    expect(back.report.items.map((i) => i.what).join("\n")).not.toMatch(/were split/);
  });

  test("padding a merge past the used columns keeps the header row", async () => {
    const doc = new Y.Doc();
    textToDoc(["---", "ycsv_version: 1", "---", "a,b,c", "x,1,2", ""].join("\n"), doc);
    const { bytes } = await docToXlsx(doc);
    const source = await readXlsx(bytes.buffer.slice(0) as ArrayBuffer);
    const sheet = source.sheets[0] as never as { grid: unknown[][]; merges: string[] };
    sheet.grid = [
      [{ value: "Name" }, { value: "Amount" }],
      [{ value: "Alice" }, { value: "10" }],
    ];
    sheet.merges = ["A2:C2"];
    const back = convertBook(source, "x.xlsx");
    expect(back.text).toContain("header: true");
    expect(back.text).toMatch(/merges:\n {2}- Name1:C1\n/);
  });

  test("a whole-row merge does not grow the sheet", async () => {
    const doc = new Y.Doc();
    textToDoc(["---", "ycsv_version: 1", "---", "a,b", "x,1", ""].join("\n"), doc);
    const { bytes } = await docToXlsx(doc);
    const source = await readXlsx(bytes.buffer.slice(0) as ArrayBuffer);
    const sheet = source.sheets[0] as never as { grid: unknown[][]; merges: string[] };
    sheet.grid = Array.from({ length: 20 }, (_, r) => [{ value: `a${r}` }, { value: `b${r}` }]);
    sheet.merges = ["A3:XFD3"];
    const back = convertBook(source, "x.xlsx");
    expect(back.text).not.toContain("merges");
    expect(back.report.items.map((i) => i.what).join("\n")).toMatch(/outside the used area/);
  });

  test("XLSX: a cell that holds only the last value of a formula gets the original back", async () => {
    const doc = new Y.Doc();
    textToDoc(
      [
        "---",
        "ycsv_version: 1",
        "columns:",
        "  - ref: tekst",
        "cells:",
        "  tekst1:",
        "    source_formula: =GOOGLETRANSLATE(A1)",
        "---",
        "tekst",
        "Hallo",
        "",
      ].join("\n"),
      doc,
    );
    const { bytes } = await docToXlsx(doc);
    const book = await readXlsx(bytes.buffer.slice(0) as ArrayBuffer);
    const cell = book.sheets[0]?.grid[1]?.[0];
    expect(cell?.formula).toBe("GOOGLETRANSLATE(A1)");
    expect(cell?.value).toBe("Hallo");
  });

  test("XLSX round trip keeps every formula", async () => {
    const doc = new Y.Doc();
    textToDoc(TEXT, doc);
    const { bytes } = await docToXlsx(doc);
    const back = convertBook(await readXlsx(bytes.buffer.slice(0) as ArrayBuffer), "x.xlsx");
    expect(back.text).toContain("=prijs1*aantal1");
    expect(back.text).toContain("=SUM(prijs)");
    expect(back.text).toMatch(/=SUM\(producten!totaal1:(producten!)?totaal2\)/);
    expect(back.text).toContain("'=hack");
  });

  test("XLSX round trip keeps wrap text and row heights", async () => {
    const doc = new Y.Doc();
    textToDoc(
      "---\nheader: true\ncolumns:\n  - ref: notitie\n    style:\n      wrap: true\n  - ref: n\nrow_heights:\n  2: 80\n---\nnotitie,n\nlang,1\nkort,2\n",
      doc,
    );
    const { bytes } = await docToXlsx(doc);
    const book = await readXlsx(bytes.buffer.slice(0) as ArrayBuffer);
    expect(book.sheets[0]?.grid[1]?.[0]?.wrap).toBe(true);
    expect(book.sheets[0]?.grid[1]?.[1]?.wrap).toBeUndefined();
    // 80 px is 60 pt in the file, and 80 px again on the way back.
    expect(book.sheets[0]?.heights?.[2]).toBe(80);
    const back = convertBook(book, "x.xlsx");
    expect(back.text).toMatch(/wrap: true/);
    expect(back.text).toMatch(/row_heights:\n\s+"?2"?: 80/);
  });

  test("XLSX round trip keeps wrap on a single cell and a column override", async () => {
    const doc = new Y.Doc();
    textToDoc(
      "---\nheader: true\ncolumns:\n  - ref: a\n  - ref: b\n    style:\n      wrap: true\ncells:\n  a1:\n    style:\n      wrap: true\n  b2:\n    style:\n      wrap: false\n---\na,b\nlang,lang\nkort,kort\n",
      doc,
    );
    const { bytes } = await docToXlsx(doc);
    const book = await readXlsx(bytes.buffer.slice(0) as ArrayBuffer);
    const grid = book.sheets[0]?.grid;
    expect(grid?.[1]?.[0]?.wrap).toBe(true);
    expect(grid?.[2]?.[0]?.wrap).toBeUndefined();
    expect(grid?.[1]?.[1]?.wrap).toBe(true);
    expect(grid?.[2]?.[1]?.wrap).toBeUndefined();
    const back = convertBook(book, "x.xlsx");
    expect(back.text).toMatch(/a1:\n\s+style:\n\s+wrap: true/);
    expect(back.text).not.toMatch(/a2:/);
    expect(back.report.items.some((item) => /single cells is not kept/.test(item.what))).toBe(
      false,
    );
    // Reading it again keeps the cell wrapped.
    const doc2 = new Y.Doc();
    textToDoc(back.text, doc2);
    expect(docToText(doc2)).toMatch(/a1:\n\s+style:\n\s+wrap: true/);
  });

  test("CSV: values, injection escaped, BOM and CRLF", () => {
    const doc = new Y.Doc();
    textToDoc(TEXT, doc);
    const values = new InThreadValues(doc);
    const first = sheetIds(doc)[0] as string;
    const csv = sheetToCsv(doc, first, (s, r, row) => values.formulaValue(s, r, row), ";");
    values.destroy();
    expect(csv.startsWith("﻿")).toBe(true);
    expect(csv.slice(1).split("\r\n")).toEqual([
      "product;prijs;aantal;totaal",
      "Appels;0.45;6;2.7",
      "Brood;2.99;2;7.2358",
      "'=hack;1;1;4.44",
      "",
    ]);
  });

  describe("CSV and TSV download options", () => {
    const TRICKY = `---
ycsv_version: 1
columns:
  - ref: naam
    type: string
  - ref: code
    type: string
  - ref: prijs
    type: number
  - ref: dubbel
    type: number
---
naam,code,prijs,dubbel
"Kaas, oud",1.5,4.5,=prijs1*2
"tab	here",007,-1.25,=prijs2*2
"zegt ""hoi""",x,10,=prijs3*2
"twee
regels",,,
`;
    const run = (options: Parameters<typeof sheetToCsv>[3]) => {
      const doc = new Y.Doc();
      textToDoc(TRICKY, doc);
      const values = new InThreadValues(doc);
      const out = sheetToCsv(
        doc,
        sheetIds(doc)[0] as string,
        (s, r, row) => values.formulaValue(s, r, row),
        options,
      );
      values.destroy();
      return out;
    };

    test("comma: quotes values with a comma, quote or line break; point decimals", () => {
      expect(run({ delimiter: ",", bom: false })).toBe(
        [
          "naam,code,prijs,dubbel",
          '"Kaas, oud",1.5,4.5,9',
          "tab\there,007,-1.25,-2.5",
          '"zegt ""hoi""",x,10,20',
          '"twee\nregels",,,',
          "",
        ].join("\r\n"),
      );
    });

    test("semicolon with a comma decimal mark: numbers only, text columns as typed", () => {
      const lines = run({ delimiter: ";", decimalMark: "," }).slice(1).split("\r\n");
      expect(lines.slice(0, 3)).toEqual([
        "naam;code;prijs;dubbel",
        "Kaas, oud;1.5;4,5;9",
        "tab\there;007;-1,25;-2,5",
      ]);
    });

    test("tab: a value with a tab is quoted, a comma is not; BOM on by default", () => {
      const out = run({ delimiter: "\t" });
      expect(out.startsWith("\uFEFF")).toBe(true);
      const lines = out.slice(1).split("\r\n");
      expect(lines[1]).toBe("Kaas, oud\t1.5\t4.5\t9");
      expect(lines[2]).toBe('"tab\there"\t007\t-1.25\t-2.5');
    });
  });

  test("escapeCsvValue", () => {
    expect(escapeCsvValue("-5")).toBe("-5");
    expect(escapeCsvValue("-x")).toBe("'-x");
    expect(escapeCsvValue("@SUM(1)")).toBe("'@SUM(1)");
    expect(escapeCsvValue("+31 6")).toBe("'+31 6");
    expect(escapeCsvValue("plain")).toBe("plain");
  });

  test("Excel sheet names: valid and unique", () => {
    expect(excelSheetNames(["a/b", "A B", "a b", "x".repeat(40)])).toEqual([
      "a b",
      "A B 2",
      "a b 3",
      "x".repeat(31),
    ]);
  });
});

describe("spike 11 fixtures", () => {
  test("LibreOffice XLSX: four sheets, every loss reported, most formulas match", async () => {
    const { text, report } = await importSpreadsheet(
      fixture("studio.libreoffice.xlsx"),
      "studio.xlsx",
    );
    expect(report.sheets).toBe(4);
    expect(report.formulas).toBe(42);
    // Spike 11 measured 29 of 37 engine values equal to LibreOffice's; the rest are engine gaps.
    expect(mismatches(report).length).toBeLessThanOrEqual(12);
    const whats = report.items.map((i) => i.what).join("\n");
    expect(text).toMatch(/merges:/);
    expect(whats).toMatch(/2 notes will show as comments/);
    // The note text goes into `notes`, keyed by address (YCSV §3.8), for the app to convert.
    expect(text).toMatch(/\n {4}notes:\n {6}\S[^\n]*: \S/);
    expect(whats).toMatch(/hidden sheet/);
    // Empty rows keep their number (§7.2): the Q1 sheet's second row is empty.
    // The title merge A1:D1 reaches past the last filled column: the sheet grows to keep it.
    expect(text).toContain("---\nOverzicht Q1 2026,,,\n\nKengetal,Waarde,,\n");
    const doc = new Y.Doc();
    textToDoc(text, doc);
    expect(docToYcsv(doc)).toBe(text);
  });

  test("ODS reads the same workbook", async () => {
    const { report } = await importSpreadsheet(fixture("studio.libreoffice.ods"), "studio.ods");
    expect(report.sheets).toBe(4);
    expect(report.formulas).toBe(42);
    expect(mismatches(report).length).toBeLessThanOrEqual(12);
    expect(report.items.some((i) => /notes? will show as comments?/.test(i.what))).toBe(true);
  });

  test("Numbers: values only, and the report says how to keep formulas", async () => {
    const { text, report } = await importSpreadsheet(fixture("native-plain.numbers"), "b.numbers");
    expect(report.formulas).toBe(0);
    expect(report.items.some((i) => i.kind === "note" && /Excel/.test(i.what))).toBe(true);
    expect(text).toContain("Huur,1250.5");
  });

  test("Google Sheets-only functions keep their value and the original formula", async () => {
    const { text } = await importSpreadsheet(fixture("google-shape.xlsx"), "g.xlsx");
    expect(text).toMatch(/source_formula: =IFERROR\(__xludf\.DUMMYFUNCTION/);
    expect(text).toContain("=SUM(Bedrag1:Bedrag3)");
  });

  test("refuses what it cannot read", async () => {
    await expect(importSpreadsheet(new ArrayBuffer(4), "x.docx")).rejects.toMatchObject({
      code: "unsupported",
    });
    await expect(importSpreadsheet(new ArrayBuffer(4), "x.xlsx")).rejects.toMatchObject({
      code: "unreadable",
    });
  });
});

describe("range validation in Excel", () => {
  test("a rule over part of a column survives an export and an import", async () => {
    const doc = new Y.Doc();
    textToDoc(
      `---\ncolumns:\n  - ref: status\nvalidate:\n  - at: status2:status3\n    list: [open, done]\n---\nstatus\nopen\ndone\nopen\ndone\n`,
      doc,
    );
    const { bytes } = await docToXlsx(doc);
    const book = await readXlsx(bytes.buffer.slice(0) as ArrayBuffer);
    expect([...(book.sheets[0]?.validations.keys() ?? [])].sort()).toEqual(["A3", "A4"]);
    const text = convertBook(book, "x").text;
    expect(text).toContain("at: status2:status3");
    expect(text).toContain("- open");
  });

  test("a list that only warns keeps its alert style", async () => {
    const doc = new Y.Doc();
    textToDoc(
      `---\ncolumns:\n  - ref: status\n    validate:\n      list: [open, done]\n      list_warn: true\n---\nstatus\nopen\n`,
      doc,
    );
    const { bytes } = await docToXlsx(doc);
    const book = await readXlsx(bytes.buffer.slice(0) as ArrayBuffer);
    expect(book.sheets[0]?.validations.get("A2")).toMatchObject({ errorStyle: "warning" });
    expect(convertBook(book, "x").text).toContain("list_warn: true");
  });
});
