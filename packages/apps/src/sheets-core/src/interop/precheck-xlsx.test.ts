// A small XLSX that would make exceljs build billions of cells is refused before exceljs
// reads it: one merge over a whole sheet, or merges that add up past the workbook limit.
import { strToU8, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { ImportError, precheckXlsx } from "./import";
import { precheckSheetJs } from "./import-guard";
import { IMPORT_MAX_XML } from "./import-guard";

function xlsx(sheets: Record<string, string[]>): ArrayBuffer {
  const files: Record<string, Uint8Array> = { "[Content_Types].xml": strToU8("<Types/>") };
  for (const [name, merges] of Object.entries(sheets)) {
    const cells = merges.map((ref) => `<mergeCell ref="${ref}"/>`).join("");
    files[`xl/worksheets/${name}.xml`] = strToU8(
      `<worksheet><sheetData/><mergeCells count="${merges.length}">${cells}</mergeCells></worksheet>`,
    );
  }
  const zip = zipSync(files);
  return zip.buffer.slice(zip.byteOffset, zip.byteOffset + zip.byteLength) as ArrayBuffer;
}

function zip(files: Record<string, string>): ArrayBuffer {
  const out = zipSync(Object.fromEntries(Object.entries(files).map(([k, v]) => [k, strToU8(v)])));
  return out.buffer.slice(out.byteOffset, out.byteOffset + out.byteLength) as ArrayBuffer;
}

const code = (bytes: ArrayBuffer) => {
  try {
    precheckXlsx(bytes);
    return null;
  } catch (error) {
    return error instanceof ImportError ? error.code : String(error);
  }
};

describe("precheckXlsx", () => {
  it("refuses a merge over a whole sheet", () => {
    expect(code(xlsx({ sheet1: ["A1:XFD1048576"] }))).toBe("too-large");
  });

  it("adds merges up across sheets", () => {
    expect(code(xlsx({ sheet1: ["A1:Z5000"], sheet2: ["A1:Z5000"] }))).toBe("too-large");
  });

  it("lets ordinary merges through", () => {
    expect(code(xlsx({ sheet1: ["A1:C1", "B3:B10"] }))).toBeNull();
  });

  it("calls bytes that are no zip unreadable", () => {
    expect(code(new TextEncoder().encode("not a zip").buffer as ArrayBuffer)).toBe("unreadable");
  });

  it("counts data validation ranges", () => {
    const sheet =
      '<worksheet><dataValidations><dataValidation sqref="A1:XFD1048576"/></dataValidations></worksheet>';
    expect(code(zip({ "xl/worksheets/sheet1.xml": sheet }))).toBe("too-large");
  });

  it("reads a merge ref in single quotes, in any attribute order, with a prefix", () => {
    const sheet = "<x:mergeCells><x:mergeCell count='1' ref = 'A1:XFD1048576'/></x:mergeCells>";
    expect(code(zip({ "xl/worksheets/sheet1.xml": sheet }))).toBe("too-large");
  });

  it("finds worksheets under a leading slash", () => {
    const sheet = '<mergeCell ref="A1:XFD1048576"/>';
    expect(code(zip({ "/xl/worksheets/sheet1.xml": sheet }))).toBe("too-large");
  });

  it("counts every entry toward the inflate budget", () => {
    const big = "a".repeat(1024 * 1024);
    const files: Record<string, string> = {};
    for (let i = 0; i < IMPORT_MAX_XML / (1024 * 1024) + 1; i += 1) files[`xl/other${i}.bin`] = big;
    expect(code(zip(files))).toBe("too-large");
  });

  it("checks the inflate budget of an ODS or Numbers zip too", () => {
    const big = "a".repeat(1024 * 1024);
    const files: Record<string, string> = {};
    for (let i = 0; i < IMPORT_MAX_XML / (1024 * 1024) + 1; i += 1) files[`part${i}.xml`] = big;
    expect(() => precheckSheetJs(zip(files), "ods")).toThrow(ImportError);
  });
});
