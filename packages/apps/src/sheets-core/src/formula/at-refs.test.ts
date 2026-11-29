import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { WorkbookEngine } from "../engine/engine";
import { hereText, refText, suggest, wholeColumnWhereValue } from "../grid/formula-assist";
import { renameColumnRefs, shiftFormula } from "../grid/shift";
import { docToText, textToDoc } from "../model/file";
import { insertRows, writeCells } from "../model/ops";
import { Workbook } from "../model/view";
import { parseFormula } from "./parser";

/**
 * ycsv-spec §8.2/§8.3: `@prijs` is this row, `prijs` the whole column (data rows),
 * `prijs3` one cell. Writers write `@prijs`; readers still accept `prijs:prijs`.
 */

/** A one-sheet YCSV file (a plain CSV has no formulas, §7.5). */
const ycsv = (body: string) => (body.startsWith("---") ? body : `---\ntitle: t\n---\n${body}`);

function open(text: string) {
  const doc = new Y.Doc();
  textToDoc(ycsv(text), doc);
  const book = new Workbook(doc);
  const engine = new WorkbookEngine(doc);
  const sheet = (ref?: string) => {
    const id = ref ? (book.sheetIdByRef(ref) as string) : (book.sheetIds()[0] as string);
    return { id, view: book.view(id) as NonNullable<ReturnType<Workbook["view"]>> };
  };
  /** Values of one column, top to bottom. */
  const column = (ref: string, sheetRef?: string) => {
    const { id, view } = sheet(sheetRef);
    return view.rowIds.map((rowId) => engine.value(id, ref, rowId));
  };
  return { doc, book, engine, sheet, column };
}

describe("parser: the reference forms", () => {
  it("reads @prijs as this row and prijs as the whole column", () => {
    expect(parseFormula("@prijs")).toEqual({ k: "this", col: "prijs" });
    expect(parseFormula("@$prijs")).toEqual({ k: "this", col: "prijs" });
    expect(parseFormula("@'Prijs incl. BTW'")).toEqual({ k: "this", col: "Prijs incl. BTW" });
    expect(parseFormula("@'q1'")).toEqual({ k: "this", col: "q1" });
    expect(parseFormula("prijs")).toEqual({ k: "name", path: "prijs" });
  });

  it("reads @jan:@dec as a same-row range and prijs:prijs as the whole column", () => {
    expect(parseFormula("@jan:@dec")).toEqual({
      k: "range",
      col: "jan",
      col2: "dec",
      from: "@",
      to: "@",
    });
    expect(parseFormula("prijs:prijs")).toEqual({ k: "range", col: "prijs", from: "*", to: "*" });
  });

  it("reads cross-sheet @ and whole-column refs", () => {
    expect(parseFormula("s_p!@prijs")).toEqual({ k: "this", col: "prijs", sheet: "s_p" });
    expect(parseFormula("s_p!prijs")).toEqual({
      k: "range",
      col: "prijs",
      from: "*",
      to: "*",
      sheet: "s_p",
    });
  });

  it("rejects @ on a cell: @prijs3, @prijs@r_x, @prijs$3", () => {
    expect(() => parseFormula("@prijs3")).toThrow("#SYNTAX");
    expect(() => parseFormula("@prijs@r_x")).toThrow("#SYNTAX");
    expect(() => parseFormula("@prijs$3")).toThrow("#SYNTAX");
    expect(() => parseFormula("@'q1'3")).toThrow("#SYNTAX");
    expect(() => parseFormula("@jan:dec")).toThrow("#SYNTAX");
  });

  it("keeps @ inside a string as text", () => {
    expect(parseFormula('"mail@example.org"')).toEqual({ k: "str", v: "mail@example.org" });
  });
});

describe("evaluation", () => {
  const BOOK = [
    "naam,prijs,aantal,totaal,som,groot",
    "a,10,2,=@prijs*@aantal,=SUM(prijs),=prijs",
    "b,5,3,=@prijs*@aantal,=SUM(prijs:prijs),=prijs*2",
    'c,1,4,=@prijs*@aantal,=SUM(totaal),"=IF(prijs>1,1,0)"',
    "",
  ].join("\n");

  it("@prijs is this row's prijs", () => {
    expect(open(BOOK).column("totaal")).toEqual([20, 15, 4]);
  });

  it("prijs is the whole column (data rows); prijs:prijs is the same", () => {
    expect(open(BOOK).column("som")).toEqual([16, 16, 39]);
  });

  it("a whole column where one value is expected is #VALUE (no spill)", () => {
    expect(open(BOOK).column("groot")).toEqual(["#VALUE", "#VALUE", "#VALUE"]);
  });

  it("SUM(prijs) inside the prijs column is circular", () => {
    const { column } = open("prijs\n10\n=SUM(prijs)\n");
    expect(column("prijs")).toEqual([10, "#CYCLE"]);
  });

  it("@jan:@dec is a row total", () => {
    const { column } = open("jan,feb,mrt,totaal\n1,2,3,=SUM(@jan:@mrt)\n4,5,6,=SUM(@jan:@mrt)\n");
    expect(column("totaal")).toEqual([6, 15]);
  });

  it("a quoted @ ref reads a column whose ref ends in a digit", () => {
    const { column } = open("q1,q2,som\n1,2,=@'q1'+@'q2'\n");
    expect(column("som")).toEqual([3]);
  });

  it("numbered refs still work", () => {
    const { column } = open(
      "prijs,aantal,totaal\n10,2,=prijs1*aantal1\n5,3,=prijs2*aantal2+totaal1\n",
    );
    expect(column("totaal")).toEqual([20, 35]);
  });

  it("cross-sheet: producten!@prijs is the same row there, producten!prijs the column", () => {
    const text = [
      "---",
      "sheets:",
      "  - ref: producten",
      "  - ref: orders",
      "---",
      "prijs",
      "10",
      "20",
      "---",
      "aantal,bedrag,alles",
      "2,=@aantal*producten!@prijs,=SUM(producten!prijs)",
      "3,=@aantal*producten!@prijs,=SUM(producten!prijs)",
      "",
    ].join("\n");
    const { column } = open(text);
    expect(column("bedrag", "orders")).toEqual([20, 60]);
    expect(column("alles", "orders")).toEqual([30, 30]);
  });

  it("recalculates a whole-column SUM when a row is added", () => {
    const { doc, sheet, column } = open("prijs,som\n10,=SUM(prijs)\n5,\n");
    const { id, view } = sheet();
    const [rowId] = insertRows({ doc, id }, 2, 1);
    const prijs = view.colIds[0] as string;
    writeCells({ doc, id }, [{ rowId: rowId as string, colId: prijs, value: "7" }]);
    expect(column("som")[0]).toBe(22);
  });

  it("recalculates @ refs when the same row changes", () => {
    const { doc, sheet, column } = open("prijs,aantal,totaal\n10,2,=@prijs*@aantal\n");
    const { id, view } = sheet();
    writeCells({ doc, id }, [
      { rowId: view.rowIds[0] as string, colId: view.colIds[0] as string, value: "11" },
    ]);
    expect(column("totaal")).toEqual([22]);
  });
});

describe("file form", () => {
  it("writes @ refs as typed and prijs:prijs as the bare ref", () => {
    const doc = new Y.Doc();
    textToDoc(ycsv("prijs,aantal,totaal,som\n10,2,=@prijs*@aantal,=SUM(prijs:prijs)\n"), doc);
    expect(docToText(doc)).toContain("=@prijs*@aantal,=SUM(prijs)");
  });

  it("keeps cross-sheet @ and whole-column refs through a round trip", () => {
    const text = [
      "---",
      "sheets:",
      "  - ref: producten",
      "  - ref: orders",
      "---",
      "prijs",
      "10",
      "---",
      "aantal,bedrag,alles",
      "2,=@aantal*producten!@prijs,=SUM(producten!prijs)",
      "",
    ].join("\n");
    const doc = new Y.Doc();
    textToDoc(text, doc);
    expect(docToText(doc)).toContain("=@aantal*producten!@prijs,=SUM(producten!prijs)");
  });
});

describe("fill, copy and rename", () => {
  const ctx = {
    colRefs: ["prijs", "aantal", "totaal"],
    rowIds: ["r_a", "r_b", "r_c"],
    rowIndex: new Map([
      ["r_a", 0],
      ["r_b", 1],
      ["r_c", 2],
    ]),
  };

  it("fill down keeps @prijs; numbered refs move", () => {
    expect(shiftFormula("=@prijs*@aantal", 1, 0, ctx)).toBe("=@prijs*@aantal");
    expect(shiftFormula("=@prijs*aantal@r_a", 1, 0, ctx)).toBe("=@prijs*aantal@r_b");
  });

  it("fill right shifts @prijs to @aantal; @$prijs keeps its column", () => {
    expect(shiftFormula("=@prijs", 0, 1, ctx)).toBe("=@aantal");
    expect(shiftFormula("=@$prijs+@prijs", 0, 1, ctx)).toBe("=@$prijs+@aantal");
    expect(shiftFormula("=SUM(prijs)", 0, 1, ctx)).toBe("=SUM(aantal)");
  });

  it("renaming a column renames its @ refs", () => {
    expect(
      renameColumnRefs("=@prijs*@aantal+SUM(prijs)", {
        sheetId: "s",
        from: "prijs",
        to: "prijs excl",
        home: true,
      }),
    ).toBe("=@'prijs excl'*@aantal+SUM('prijs excl')");
  });

  it("an inserted row with a filled-down formula leaves every other formula untouched", () => {
    const text =
      "prijs,aantal,totaal\n10,2,=@prijs*@aantal\n5,3,=@prijs*@aantal\n1,4,=@prijs*@aantal\n";
    const { doc, sheet, column } = open(text);
    const { id, view } = sheet();
    const [newRow] = insertRows({ doc, id }, 1, 1);
    const totaal = view.colIds[2] as string;
    const above = doc.getMap("sheets"); // touch the doc: the view re-reads on change
    void above;
    const fill = shiftFormula("=@prijs*@aantal", 1, 0, {
      colRefs: view.colRefs,
      rowIds: view.rowIds,
      rowIndex: view.rowIndex,
    });
    writeCells({ doc, id }, [
      { rowId: newRow as string, colId: totaal, value: fill },
      { rowId: newRow as string, colId: view.colIds[0] as string, value: "7" },
      { rowId: newRow as string, colId: view.colIds[1] as string, value: "1" },
    ]);
    expect(docToText(doc)).toContain(
      "prijs,aantal,totaal\n10,2,=@prijs*@aantal\n7,1,=@prijs*@aantal\n5,3,=@prijs*@aantal\n1,4,=@prijs*@aantal\n",
    );
    expect(column("totaal")).toEqual([20, 7, 15, 4]);
  });
});

describe("editor", () => {
  const colRef = (c: number) => ["prijs", "aantal", "q1", "'Prijs incl'"][c] ?? "";

  it("a pick on the edited row writes @prijs; other rows keep their number", () => {
    expect(refText({ r1: 2, c1: 0, r2: 2, c2: 0 }, 2, colRef)).toBe("@prijs");
    expect(refText({ r1: 0, c1: 0, r2: 0, c2: 0 }, 2, colRef)).toBe("prijs1");
    expect(refText({ r1: 2, c1: 0, r2: 2, c2: 1 }, 2, colRef)).toBe("@prijs:@aantal");
    expect(refText({ r1: 0, c1: 0, r2: 1, c2: 0 }, 2, colRef)).toBe("prijs1:prijs2");
  });

  it("quotes @ refs that end in a digit or are not bare", () => {
    expect(hereText("q1")).toBe("@'q1'");
    expect(hereText("'Prijs incl'")).toBe("@'Prijs incl'");
    expect(refText({ r1: 0, c1: 2, r2: 0, c2: 2 }, 0, colRef)).toBe("@'q1'");
  });

  it("autocomplete offers @prijs outside a call and the whole column first inside one", () => {
    const columns = [{ ref: "prijs" }, { ref: "aantal" }];
    const cols = (draft: string) =>
      suggest(draft, draft.length, columns, {})
        ?.items.filter((i) => i.kind === "col")
        .map((i) => i.insert);
    expect(cols("=pri")).toEqual(["@prijs"]);
    expect(cols("=SUM(pri")).toEqual(["prijs", "@prijs"]);
    expect(suggest("=@pr", 4, columns, {})?.items.map((i) => i.insert)).toEqual(["prijs"]);
  });

  it("hints @prijs for a whole column where one value is expected", () => {
    const isColumn = (ref: string) => ref === "prijs" || ref === "aantal";
    expect(wholeColumnWhereValue("=prijs", isColumn)).toBe("prijs");
    expect(wholeColumnWhereValue("=prijs*2", isColumn)).toBe("prijs");
    expect(wholeColumnWhereValue("=IF(aantal>1,1,0)", isColumn)).toBe("aantal");
    expect(wholeColumnWhereValue("=SUM(prijs)", isColumn)).toBeNull();
    expect(wholeColumnWhereValue("=@prijs*2", isColumn)).toBeNull();
  });
});

describe("& joins text (spec §8.6)", () => {
  it("joins values, looser than + and tighter than =", () => {
    const { column } = open(
      'naam,n,uit\nAppels,2,"=@naam&"" (""&@n+1&"")"""\nPeren,TRUE,"=@naam&@n=""PerenTRUE"""\n',
    );
    expect(column("uit")).toEqual(["Appels (3)", true]);
  });
});
