import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { createSheetUndoManager } from "../collab/undo";
import { textToDoc } from "../model/file";
import { Workbook } from "../model/view";
import { moveRows } from "../model/ops";
import { sheetIds } from "../model/workbook";
import { DEFAULT_FIND_OPTIONS, findInSheets } from "./find";
import { findSheetOf } from "./find-book";
import { replaceMatches } from "./find-replace";
import type { ValueSource } from "../engine/host";

const found = (...args: Parameters<typeof findInSheets>) => findInSheets(...args).matches;

const FILE = `---
ycsv_version: 1
sheets:
  - ref: a
    header: true
    columns:
      - ref: name
      - ref: n
        type: number
      - ref: f
  - ref: b
    header: true
---
name,n,f
Brood,1.5,=n1*2
broodje,2,=n2
Melk,3,x
---
t
brood
`;

const noValues = {
  formulaValue: () => undefined,
  subscribe: () => () => {},
  getVersion: () => 0,
} as unknown as ValueSource;

function setup() {
  const doc = new Y.Doc();
  textToDoc(FILE, doc);
  return { doc, book: new Workbook(doc), ids: sheetIds(doc) };
}

const search = (book: Workbook, ids: string[], query: string, patch = {}) => {
  const options = { ...DEFAULT_FIND_OPTIONS, ...patch };
  const sheets = (options.allSheets ? ids : ids.slice(0, 1)).map((id) =>
    findSheetOf(book, noValues, id, undefined, options.formulas)!,
  );
  return { options, matches: found(sheets, query, options) };
};

describe("replace (#2653)", () => {
  it("changes the stored text through the editing path, as one undo step", () => {
    const { doc, book, ids } = setup();
    const undo = createSheetUndoManager(doc);
    const { options, matches } = search(book, ids, "brood");
    expect(matches).toHaveLength(2);
    const result = replaceMatches(book, matches, "brood", "Bread", options);
    expect(result).toEqual({ replaced: 2, skipped: 0 });
    const view = book.view(ids[0] as string)!;
    expect([view.raw(0, 0), view.raw(1, 0)]).toEqual(["Bread", "Breadje"]);
    undo.undo();
    expect([view.raw(0, 0), view.raw(1, 0)]).toEqual(["Brood", "broodje"]);
  });

  it("all sheets: one transaction, so one undo step", () => {
    const { doc, book, ids } = setup();
    const undo = createSheetUndoManager(doc);
    const { options, matches } = search(book, ids, "brood", { allSheets: true });
    expect(matches).toHaveLength(3);
    replaceMatches(book, matches, "brood", "Bread", options);
    expect(book.view(ids[1] as string)!.raw(0, 0)).toBe("Bread");
    undo.undo();
    expect(book.view(ids[1] as string)!.raw(0, 0)).toBe("brood");
    expect(book.view(ids[0] as string)!.raw(0, 0)).toBe("Brood");
  });

  it("leaves formulas alone unless asked, and rewrites them in file form when asked", () => {
    const { book, ids } = setup();
    const plain = search(book, ids, "n1");
    expect(plain.matches).toHaveLength(0);
    const asked = search(book, ids, "n1", { formulas: true });
    expect(asked.matches).toHaveLength(1);
    replaceMatches(book, asked.matches, "n1", "n2", asked.options);
    const view = book.view(ids[0] as string)!;
    const file = findSheetOf(book, noValues, ids[0] as string, undefined, true)!;
    expect(file.stored(0, 2)).toBe("=n2*2");
    expect(view.raw(0, 2)).not.toBe("=n1*2");
  });

  it("counts a cell found only by what it shows as skipped, and writes nothing there", () => {
    const { book, ids } = setup();
    const view = book.view(ids[0] as string)!;
    const shown = { ...noValues, formulaValue: () => "Zout" } as unknown as ValueSource;
    const sheet = findSheetOf(book, shown, ids[0] as string, undefined, false)!;
    const matches = found([sheet], "zout", DEFAULT_FIND_OPTIONS);
    expect(matches.map((m) => m.replaceable)).toEqual([false, false]);
    const before = view.raw(0, 2);
    expect(replaceMatches(book, matches, "zout", "x", DEFAULT_FIND_OPTIONS)).toEqual({
      replaced: 0,
      skipped: 2,
    });
    expect(view.raw(0, 2)).toBe(before);
  });

  it("writes to the cell it found when rows move before the replace", () => {
    const { doc, book, ids } = setup();
    const { options, matches } = search(book, ids, "brood");
    moveRows({ doc, id: ids[0] as string }, 2, 1, 0);
    replaceMatches(book, matches, "brood", "x", options);
    const view = book.view(ids[0] as string)!;
    expect([0, 1, 2].map((r) => view.raw(r, 0))).toEqual(["Melk", "x", "xje"]);
  });

  it("does not touch hidden rows", () => {
    const { book, ids } = setup();
    const { options, matches } = search(book, ids, "brood");
    const hidden = matches.map((m, i) => (i === 0 ? { ...m, hidden: true } : m));
    expect(replaceMatches(book, hidden, "brood", "x", options).replaced).toBe(1);
    expect(book.view(ids[0] as string)!.raw(0, 0)).toBe("Brood");
  });

  it("regex: groups in the replacement, formulas only when asked", () => {
    const { book, ids } = setup();
    const view = book.view(ids[0] as string)!;
    const { options, matches } = search(book, ids, "^(\\w)(\\w+)$", { regex: true });
    replaceMatches(book, matches, "^(\\w)(\\w+)$", "$2$1", options);
    expect(view.raw(0, 0)).toBe("roodB");
    expect(search(book, ids, "n1", { regex: true }).matches).toHaveLength(0);
    expect(search(book, ids, "n\\d", { regex: true, formulas: true }).matches.length).toBe(2);
  });
});
