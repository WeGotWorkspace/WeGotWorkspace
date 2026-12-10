import * as Y from "yjs";
import { describe, expect, it } from "vitest";
import { docToText, textToDoc } from "./file";
import { moveRowIds, renameColumn, deleteRows, deleteColumns } from "./ops";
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

  it("keeps a header-bounded rule when its data corner row is deleted", () => {
    const doc = new Y.Doc();
    textToDoc(FILE.replace("at: status1:status2", "at: status0:status2"), doc);
    const sheet = { doc, id: sheetIds(doc)[0] as string };
    const parts = partsOf(sheetsOf(doc).get(sheet.id) as Y.Map<unknown>);
    const refs = ["status", "aantal"];
    const covered = () => {
      const index = new Map(parts.rowOrder.toArray().map((id, i) => [id, i]));
      return resolveRangeRules(readRangeRules(parts.meta), refs, index).filter((r) => r.c1 === 0);
    };
    deleteRows(sheet, [1]);
    expect(docToText(doc)).toContain("at: status0:status1");
    expect(covered()).toHaveLength(1);
    expect(covered()[0]?.r2).toBe(0);
    deleteRows(sheet, [0]);
    expect(docToText(doc)).not.toContain("status0");
    expect(covered()).toHaveLength(0);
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

  it("writes back entries it cannot apply, unchanged", () => {
    const doc = new Y.Doc();
    textToDoc(
      FILE.replace(
        "validate:\n",
        "validate:\n  - at: nosuch1:nosuch2\n    required: true\n  - required: true\n",
      ),
      doc,
    );
    const text = docToText(doc);
    expect(text).toContain("at: nosuch1:nosuch2");
    expect(text).toMatch(/- required: true/);
  });

  it("keeps a header address off the data rows", () => {
    const doc = new Y.Doc();
    textToDoc(FILE.replace("at: status1:status2", "at: status0"), doc);
    const id = sheetIds(doc)[0] as string;
    const p = partsOf(sheetsOf(doc).get(id) as Y.Map<unknown>);
    const refs = ["status", "aantal"];
    const index = new Map(p.rowOrder.toArray().map((r, i) => [r, i] as const));
    const [rule] = resolveRangeRules(readRangeRules(p.meta), refs, index);
    expect(rule && rule.r2 < 0).toBe(true);
    expect(docToText(doc)).toContain("at: status0");
  });

  it("covers the columns that stay when a corner column is deleted", () => {
    const doc = new Y.Doc();
    textToDoc(FILE.replace("at: status1:status2", "at: status1:aantal2"), doc);
    const sheet = { doc, id: sheetIds(doc)[0] as string };
    deleteColumns(sheet, [0]);
    expect(docToText(doc)).toContain("at: aantal1:aantal2");
    deleteColumns(sheet, [0]);
    expect(docToText(doc)).not.toContain("at: aantal1");
  });
});

describe("range rules through Source apply and version restore", () => {
  const rulesOf = (doc: Y.Doc) => docToText(doc).match(/validate:[\s\S]*?\n---/)?.[0];

  it("keeps the rules after a Source-pane apply", async () => {
    const { applySourceText } = await import("./source-apply");
    const { doc } = load();
    const before = rulesOf(doc);
    expect(applySourceText(doc, docToText(doc)).ok).toBe(true);
    // The next save still writes the rules, identical.
    expect(rulesOf(doc)).toBe(before);
    expect(before).toContain("at: status1:status2");
  });

  it("keeps the rules after a version restore", async () => {
    const { restoreWorkbookToText } = await import("../collab/restore-ycsv");
    const { doc } = load();
    const target = docToText(doc);
    const before = rulesOf(doc);
    restoreWorkbookToText(doc, target);
    expect(rulesOf(doc)).toBe(before);
    // And onto a doc that had other rules.
    const other = new Y.Doc();
    textToDoc(FILE.replace("at: status1:status2", "at: status2:status3"), other);
    restoreWorkbookToText(other, target);
    expect(rulesOf(other)).toBe(before);
  });
});

describe("range rules and sort", () => {
  const SORT_FILE = `---
ycsv_version: 1
columns:
  - ref: naam
  - ref: status
validate:
  - at: status
    list: [open, done]
  - at: status2:status3
    list: [open]
  - at: status1:status4
    list: [done]
  - at: status0:status3
    list: [open]
  - at: status2
    list: [done]
---
naam,status
c,open
a,open
d,open
b,open
`;

  it("keeps each rule on the same positions, so the same cells stay marked", async () => {
    const { sortRows } = await import("./ops");
    const { SheetView } = await import("./view");
    const doc = new Y.Doc();
    textToDoc(SORT_FILE, doc);
    const id = sheetIds(doc)[0] as string;
    const view = new SheetView(doc, id);
    const covered = () => {
      const p = partsOf(sheetsOf(doc).get(id) as Y.Map<unknown>);
      const rows = p.rowOrder.toArray();
      const idx = new Map(rows.map((r, i) => [r, i] as const));
      return resolveRangeRules(readRangeRules(p.meta), ["naam", "status"], idx).map((r) => [
        r.r1,
        r.r2,
        r.c1,
        r.c2,
      ]);
    };
    const before = covered();
    expect(sortRows({ doc, id }, view.colIds[0] as string)).toBe(true);
    expect(before).toContainEqual([1, 2, 1, 1]);
    // A one-cell rule keeps its position too: data index 1.
    expect(before).toContainEqual([1, 1, 1, 1]);
    expect(before).toHaveLength(5);
    // Header-bounded: the header corner is index -1, the data corner is row 3.
    expect(before).toContainEqual([-1, 2, 1, 1]);
    expect(covered()).toEqual(before);
    const text = docToText(doc);
    expect(text).toContain("at: status\n");
    expect(text).toContain("at: status2:status3");
    expect(text).toContain("at: status1:status4");
    expect(text).toContain("at: status0:status3");
    expect(text).toContain("at: status2\n");
  });

  it("keeps a one-cell rule on a column whose name has a colon on the same position", async () => {
    const { sortRows } = await import("./ops");
    const { SheetView } = await import("./view");
    const doc = new Y.Doc();
    textToDoc(
      `---
ycsv_version: 1
columns:
  - ref: "a:b"
  - ref: naam
validate:
  - at: "'a:b'2"
    list: [x]
---
a:b,naam
x,c
x,a
x,d
x,b
`,
      doc,
    );
    const id = sheetIds(doc)[0] as string;
    const view = new SheetView(doc, id);
    const covered = () => {
      const p = partsOf(sheetsOf(doc).get(id) as Y.Map<unknown>);
      const idx = new Map(p.rowOrder.toArray().map((r, i) => [r, i] as const));
      return resolveRangeRules(readRangeRules(p.meta), ["a:b", "naam"], idx).map((r) => [
        r.r1,
        r.r2,
        r.c1,
        r.c2,
      ]);
    };
    expect(covered()).toEqual([[1, 1, 0, 0]]);
    expect(sortRows({ doc, id }, view.colIds[1] as string)).toBe(true);
    expect(covered()).toEqual([[1, 1, 0, 0]]);
    expect(docToText(doc)).toContain("'a:b'2");
  });
});
