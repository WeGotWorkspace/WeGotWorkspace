import * as Y from "yjs";
import { describe, expect, it } from "vitest";
import { docToText, textToDoc } from "./file";
import { deleteColumns, moveRowIds, renameColumn, deleteRows } from "./ops";
import { cleanRule, readRangeRules, resolveRangeRules } from "./range-rules";
import { removeRangeRule, setRangeRule } from "./range-rules-ops";
import { sheetIds, sheetsOf, partsOf } from "./workbook";

const FILE = `---
ycsv_version: 1
columns:
  - ref: status
  - ref: aantal
validate:
  - at: status1:status2
    list: [open, done]
  - at: aantal
    range: { min: 0, integer: true }
---
status,aantal
open,1
done,2
open,3
`;

function load() {
  const doc = new Y.Doc();
  textToDoc(FILE, doc);
  const id = sheetIds(doc)[0] as string;
  return { doc, sheet: { doc, id }, parts: partsOf(sheetsOf(doc).get(id) as Y.Map<unknown>) };
}

describe("range validation rules", () => {
  it("round-trips the sheet-level validate list", () => {
    const { doc } = load();
    const text = docToText(doc);
    expect(text).toContain("at: status1:status2");
    expect(text).toContain("at: aantal");
  });

  it("follows its rows when they move", () => {
    const { doc, sheet, parts } = load();
    const rowIds = parts.rowOrder.toArray();
    // The third row moves to the top: the rule keeps its two rows.
    moveRowIds(sheet, [rowIds[2] as string], rowIds[0] as string);
    const text = docToText(doc);
    // Row 3 moved above row 1: the corners swap in the doc, the file still reads top to bottom.
    expect(text).toContain("at: status2:status3");
    moveRowIds(sheet, [rowIds[0] as string], rowIds[2] as string);
    expect(docToText(doc)).toMatch(/at: status\d:status\d/);
    expect(docToText(doc)).not.toMatch(/at: status3:status/);
  });

  it("follows a renamed column", () => {
    const { doc, sheet, parts } = load();
    const colId = parts.colOrder.toArray()[0] as string;
    renameColumn(sheet, colId, "toestand");
    expect(docToText(doc)).toContain("at: toestand1:toestand2");
  });

  it("drops a rule whose rows are all deleted", () => {
    const { doc, sheet } = load();
    deleteRows(sheet, [0, 1]);
    expect(docToText(doc)).not.toContain("status1");
  });

  it("shrinks a rule when one of its corner rows is deleted", () => {
    const { doc, sheet } = load();
    deleteRows(sheet, [0]);
    expect(docToText(doc)).toContain("at: status1\n");
  });

  it("resolves to indexes and edits by address", () => {
    const { sheet, parts } = load();
    const refs = ["status", "aantal"];
    const index = new Map(parts.rowOrder.toArray().map((id, i) => [id, i]));
    const rules = resolveRangeRules(readRangeRules(parts.meta), refs, index);
    expect(rules[0]).toMatchObject({ r1: 0, r2: 1, c1: 0, c2: 0 });
    expect(rules[1]).toMatchObject({ r1: 0, r2: Infinity, c1: 1, c2: 1 });
    const at = readRangeRules(parts.meta)[0]?.at as string;
    setRangeRule(sheet, at, { required: true });
    expect(readRangeRules(parts.meta)[0]).toMatchObject({ at, required: true });
    removeRangeRule(sheet, at);
    expect(readRangeRules(parts.meta)).toHaveLength(1);
  });

  it("keeps list_warn and list_arrow only with a list", () => {
    expect(cleanRule({ list: ["a"], list_warn: true, list_arrow: false })).toEqual({
      list: ["a"],
      list_warn: true,
      list_arrow: false,
    });
    expect(cleanRule({ required: true, list_warn: true, list_arrow: false })).toEqual({
      required: true,
    });
  });

  it("keeps entries the grid cannot apply, unchanged", () => {
    const file = `---\nycsv_version: 1\ncolumns:\n  - ref: status\nvalidate:\n  - at: nosuch1:nosuch2\n    required: true\n  - required: true\n  - at: status9\n    required: true\n  - at: status1\n    required: true\n---\nstatus\nopen\n`;
    const doc = new Y.Doc();
    textToDoc(file, doc);
    const text = docToText(doc);
    expect(text).toContain("at: nosuch1:nosuch2");
    expect(text).toContain("at: status9");
    expect(text).toContain("at: status1");
    expect(text.match(/required: true/g)).toHaveLength(4);
  });

  it("a header address marks no data row and survives a save", () => {
    const doc = new Y.Doc();
    textToDoc(
      `---\nycsv_version: 1\nsheets:\n  - ref: s\n    header: true\n    columns:\n      - ref: status\n    validate:\n      - at: status0\n        required: true\n      - at: status0:status2\n        required: true\n---\nstatus\na\nb\nc\n`,
      doc,
    );
    const { parts } = {
      parts: partsOf(sheetsOf(doc).get(sheetIds(doc)[0] as string) as Y.Map<unknown>),
    };
    const rowIndex = new Map(parts.rowOrder.toArray().map((id, i) => [id, i] as const));
    const rules = resolveRangeRules(readRangeRules(parts.meta), ["status"], rowIndex);
    expect(rules[0]).toMatchObject({ r1: -1, r2: -1 });
    expect(rules[1]).toMatchObject({ r1: -1, r2: 1 });
    const text = docToText(doc);
    expect(text).toContain("at: status0\n");
    expect(text).toContain("at: status0:status2");
  });

  it("deleting a corner column moves the rule onto the columns that stay", () => {
    const doc = new Y.Doc();
    textToDoc(
      `---\nycsv_version: 1\ncolumns:\n  - ref: status\n  - ref: aantal\nvalidate:\n  - at: status1:aantal2\n    required: true\n---\nstatus,aantal\na,1\nb,2\n`,
      doc,
    );
    const sheet = { doc, id: sheetIds(doc)[0] as string };
    const cols = partsOf(sheetsOf(doc).get(sheet.id) as Y.Map<unknown>).colOrder.toArray();
    deleteColumns(sheet, [0]);
    expect(docToText(doc)).toContain("at: aantal1:aantal2");
    deleteColumns(sheet, [0]);
    expect(docToText(doc)).not.toContain("required");
    expect(cols).toHaveLength(2);
  });
});
