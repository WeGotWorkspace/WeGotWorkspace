// A formula cannot make one huge value for every peer: array builders are gone, and
// size-driven arguments past the limits are #VALUE before the function runs.
import * as formulajs from "@formulajs/formulajs";
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { WorkbookEngine } from "../engine/engine";
import { textToDoc } from "../model/file";
import { Workbook } from "../model/view";
import { FORMULAJS_FUNCTIONS, MAX_FORMULA_TEXT } from "./eval";

function value(formula: string) {
  const doc = new Y.Doc();
  textToDoc(`---\ntitle: t\n---\na,b\n2,"${formula.replace(/"/g, '""')}"\n`, doc);
  const book = new Workbook(doc);
  const engine = new WorkbookEngine(doc);
  const id = book.sheetIds()[0] as string;
  const row = (book.view(id) as NonNullable<ReturnType<Workbook["view"]>>).rowIds[0] as string;
  return engine.value(id, "b", row);
}

function fast(formula: string) {
  const started = performance.now();
  const result = value(formula);
  expect(performance.now() - started).toBeLessThan(1_000);
  return result;
}

describe("formula bounds", () => {
  it("refuses a huge MUNIT and REPT fast", () => {
    expect(fast("=MUNIT(40000)")).toBe("#NAME");
    expect(fast('=REPT("x",500000000)')).toBe("#VALUE");
  });

  it("still repeats text within the limit", () => {
    expect(value('=REPT("ab",3)')).toBe("ababab");
    expect(value(`=LEN(REPT("x",${MAX_FORMULA_TEXT}))`)).toBe(MAX_FORMULA_TEXT);
    expect(value(`=REPT("x",${MAX_FORMULA_TEXT + 1})`)).toBe("#VALUE");
  });

  it("caps text that grows through SUBSTITUTE, TEXTJOIN and &", () => {
    expect(fast('=SUBSTITUTE(REPT("a",30000),"a",REPT("b",30000))')).toBe("#VALUE");
    expect(value('=SUBSTITUTE("a-b","-","+")')).toBe("a+b");
    expect(fast('=TEXTJOIN(REPT("x",20000),1,"a","b","c")')).toBe("#VALUE");
    expect(value('=TEXTJOIN("-",1,"a","b")')).toBe("a-b");
    expect(fast('=REPT("x",20000)&REPT("y",20000)')).toBe("#VALUE");
    expect(value('="a"&"b"')).toBe("ab");
  });

  it("bounds loop-driven arguments", () => {
    expect(fast("=WORKDAY(1,1000000000)")).toBe("#VALUE");
    expect(fast("=CRITBINOM(1000000000,0.5,0.9)")).toBe("#VALUE");
    expect(fast("=ROMAN(1000000000)")).toBe("#VALUE");
    expect(fast("=BASE(1,2,100000000)")).toBe("#VALUE");
    expect(value("=ROMAN(2024)")).toBe("MMXXIV");
  });

  it("only allows functions formulajs has", () => {
    const lib = formulajs as unknown as Record<string, unknown>;
    for (const name of FORMULAJS_FUNCTIONS) expect(typeof lib[name], name).toBe("function");
    expect(FORMULAJS_FUNCTIONS.has("SUM")).toBe(true);
    expect(FORMULAJS_FUNCTIONS.has("MMULT")).toBe(false);
  });
});
