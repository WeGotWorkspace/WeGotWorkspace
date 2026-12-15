// The import prechecks cannot be stepped around: every way a small file asks for a huge
// number of cells or bytes is refused before a parser builds them.
import { strToU8, zipSync } from "fflate";
import type * as XLSXTypes from "xlsx";
import { describe, expect, it } from "vitest";
import {
  convertBook,
  importSpreadsheet,
  ImportError,
  precheckXlsx,
  readWithSheetJs,
  type SourceCell,
} from "./import";
import { areaCells, precheckOds } from "./import-guard";

const buffer = (zip: Uint8Array) =>
  zip.buffer.slice(zip.byteOffset, zip.byteOffset + zip.byteLength) as ArrayBuffer;

function xlsx(sheetXml: string, path = "xl/worksheets/sheet1.xml"): ArrayBuffer {
  return buffer(
    zipSync({
      "[Content_Types].xml": strToU8("<Types/>"),
      [path]: strToU8(`<worksheet><sheetData/>${sheetXml}</worksheet>`),
    }),
  );
}

const code = (check: () => void) => {
  try {
    check();
    return null;
  } catch (error) {
    return error instanceof ImportError ? error.code : String(error);
  }
};

describe("precheckXlsx bypasses", () => {
  it("counts data validation ranges", () => {
    const rule = `<dataValidations count="1"><dataValidation type="whole" sqref="A1:XFD1048576"/></dataValidations>`;
    expect(code(() => precheckXlsx(xlsx(rule)))).toBe("too-large");
  });

  it("adds up a space-separated sqref list", () => {
    const list = `<dataValidation sqref="A1:Z5000 AA1:AZ5000"/>`;
    expect(code(() => precheckXlsx(xlsx(list)))).toBe("too-large");
    expect(code(() => precheckXlsx(xlsx(`<dataValidation sqref="A1 B2 C3:C9"/>`)))).toBeNull();
  });

  it("reads a merge ref in single quotes, after other attributes, with spaces", () => {
    const merge = `<mergeCells><mergeCell xr:uid='x' ref = '$A$1:$XFD$1048576'/></mergeCells>`;
    expect(code(() => precheckXlsx(xlsx(merge)))).toBe("too-large");
  });

  it("finds a worksheet whose path starts with a slash", () => {
    const merge = `<mergeCells><mergeCell ref="A1:XFD1048576"/></mergeCells>`;
    expect(code(() => precheckXlsx(xlsx(merge, "/xl/worksheets/sheet1.xml")))).toBe("too-large");
  });

  it("counts every entry toward the inflate budget, not only worksheets", () => {
    const zip = zipSync(
      {
        "xl/worksheets/sheet1.xml": strToU8("<worksheet/>"),
        "xl/media/big.bin": new Uint8Array(1024 * 1024 + 1),
      },
      { level: 1 },
    );
    // A small budget: inflating the real IMPORT_MAX_XML is slow under coverage.
    expect(code(() => precheckXlsx(buffer(zip), 1024 * 1024))).toBe("too-large");
    expect(code(() => precheckXlsx(buffer(zip), 2 * 1024 * 1024))).toBeNull();
  });

  it("counts what an entry inflates to, not the size it declares", () => {
    const merge = `<mergeCells><mergeCell ref="A1:XFD1048576"/></mergeCells>${" ".repeat(1000)}`;
    const zip = new Uint8Array(xlsx(merge));
    const view = new DataView(zip.buffer);
    // Declare the worksheet as 10 bytes, in both headers: the merge is past that.
    for (let at = 0; at < zip.length - 4; at += 1) {
      const sig = view.getUint32(at, true);
      if (sig === 0x04034b50 && zip[at + 30] === 0x78) view.setUint32(at + 22, 10, true);
      if (sig === 0x02014b50 && zip[at + 46] === 0x78) view.setUint32(at + 24, 10, true);
    }
    expect(code(() => precheckXlsx(buffer(zip)))).toBe("too-large");
  });

  it("measures single cells and lists", () => {
    expect(areaCells("A1")).toBe(1);
    expect(areaCells("$B$2:$C$3 D4")).toBe(5);
  });
});

const NS = [
  'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0"',
  'xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0"',
].join(" ");

function ods(rows: string): ArrayBuffer {
  const content = `<office:document-content ${NS}><office:body><office:spreadsheet><table:table table:name="S">${rows}</table:table></office:spreadsheet></office:body></office:document-content>`;
  return buffer(
    zipSync({
      mimetype: strToU8("application/vnd.oasis.opendocument.spreadsheet"),
      "content.xml": strToU8(content),
      "styles.xml": strToU8(`<office:document-styles ${NS}/>`),
    }),
  );
}

describe("ODS precheck", () => {
  it("refuses a filled cell repeated over rows and columns", () => {
    const bomb = ods(
      `<table:table-row table:number-rows-repeated="1000"><table:table-cell table:number-columns-repeated="1000" office:value-type="float" office:value="1"/></table:table-row>`,
    );
    expect(code(() => precheckOds(bomb))).toBe("too-large");
  });

  it("lets trailing empty repetitions through", () => {
    const blank = ods(
      `<table:table-row><table:table-cell office:value-type="float" office:value="1"/><table:table-cell table:number-columns-repeated="16383"/></table:table-row><table:table-row table:number-rows-repeated="1048575"><table:table-cell table:number-columns-repeated="16384"/></table:table-row>`,
    );
    expect(code(() => precheckOds(blank))).toBeNull();
  });

  it("counts an empty cell written with a closing tag as empty, one with text as filled", () => {
    const rows = (cell: string) =>
      ods(`<table:table-row table:number-rows-repeated="1000">${cell}</table:table-row>`);
    const empty = `<table:table-cell table:number-columns-repeated="16384"></table:table-cell>`;
    expect(code(() => precheckOds(rows(empty)))).toBeNull();
    const text = `<table:table-cell table:number-columns-repeated="1000"><text:p>x</text:p></table:table-cell>`;
    expect(code(() => precheckOds(rows(text)))).toBe("too-large");
  });

  it("refuses the bomb through the import too, before SheetJS", async () => {
    const bomb = ods(
      `<table:table-row table:number-rows-repeated="10000"><table:table-cell table:number-columns-repeated="10000" office:value-type="float" office:value="1"/></table:table-row>`,
    );
    const started = performance.now();
    await expect(importSpreadsheet(bomb, "x.ods")).rejects.toMatchObject({ code: "too-large" });
    expect(performance.now() - started).toBeLessThan(2_000);
  });

  it("refuses a sheet longer than SheetJS reads", async () => {
    const XLSX = await import("xlsx");
    const wb = XLSX.utils.book_new();
    const sheet = { "!ref": "A1:A3000", A1: { t: "n", v: 1 }, A3000: { t: "n", v: 2 } };
    XLSX.utils.book_append_sheet(wb, sheet as XLSXTypes.WorkSheet, "S");
    const out = XLSX.write(wb, { type: "array", bookType: "ods", compression: true });
    // A small row limit: building the real one (250,001 rows) is slow under coverage.
    await expect(readWithSheetJs(out as ArrayBuffer, "ods", 1_001)).rejects.toMatchObject({
      code: "too-large",
    });
    await expect(readWithSheetJs(out as ArrayBuffer, "ods", 3_001)).resolves.toBeDefined();
  });
});

describe("convertBook", () => {
  it("checks the size before padding rows", () => {
    const grid: (SourceCell | undefined)[][] = [];
    const first: (SourceCell | undefined)[] = [];
    first[19_999] = { value: "far right" };
    grid[0] = first;
    grid[99_999] = [{ value: "far down" }];
    const sheet = {
      name: "S",
      hidden: false,
      grid,
      merges: [],
      widths: [],
      validations: new Map(),
    };
    const started = performance.now();
    expect(
      code(() => convertBook({ format: "xlsx", sheets: [sheet], names: [], formulas: true }, "x")),
    ).toBe("too-large");
    expect(performance.now() - started).toBeLessThan(1_000);
  });

  it("maps validation over part of a column to a sheet-level rule with an address", () => {
    const grid: (SourceCell | undefined)[][] = [
      [{ value: "status" }, { value: "n" }],
      [{ value: "open" }, { value: 1 }],
      [{ value: "done" }, { value: 2 }],
      [{ value: "open" }, { value: 3 }],
    ];
    const list = { type: "list", formulae: ['"open,done"'] };
    const whole = { type: "whole", operator: "between", formulae: [0, 9] };
    const sheet = {
      name: "S",
      hidden: false,
      grid,
      merges: [],
      widths: [],
      validations: new Map<string, { type: string; operator?: string; formulae?: unknown[] }>([
        ["A2", list],
        ["A3", list],
        ["B2", whole],
        ["B3", whole],
        ["B4", whole],
      ]),
    };
    const { text } = convertBook(
      { format: "xlsx", sheets: [sheet], names: [], formulas: true },
      "x",
    );
    expect(text).toContain("at: status1:status2");
    // The second column is covered end to end: it stays a column rule.
    expect(text).toContain("max: 9");
    expect(text).not.toContain("at: n");
  });
});
