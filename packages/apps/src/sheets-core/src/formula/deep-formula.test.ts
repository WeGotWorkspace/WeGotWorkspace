// One very long formula never stops the sheet: past MAX_AST_DEPTH it is `#VALUE`, and the
// other cells keep their values (a 5000-term chain used to overflow the stack).
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { WorkbookEngine } from "../engine/engine";
import { textToDoc } from "../model/file";
import { Workbook } from "../model/view";
import { MAX_AST_DEPTH } from "./graph";

function chain(terms: number): string {
  return `=${Array.from({ length: terms }, () => "@a").join("+")}`;
}

function values(formula: string) {
  const doc = new Y.Doc();
  textToDoc(`---\ntitle: t\n---\na,b,c\n2,"${formula}",=@a*3\n`, doc);
  const book = new Workbook(doc);
  const engine = new WorkbookEngine(doc);
  const id = book.sheetIds()[0] as string;
  const row = (book.view(id) as NonNullable<ReturnType<Workbook["view"]>>).rowIds[0] as string;
  return { b: engine.value(id, "b", row), c: engine.value(id, "c", row) };
}

describe("a very deep formula", () => {
  it("is #VALUE and the rest of the sheet still computes", () => {
    expect(values(chain(5000))).toEqual({ b: "#VALUE", c: 6 });
  });

  it("still computes a long but real formula", () => {
    expect(values(chain(MAX_AST_DEPTH - 1)).b).toBe(2 * (MAX_AST_DEPTH - 1));
  });
});
