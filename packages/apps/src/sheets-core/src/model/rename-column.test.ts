import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { renameColumnRefs } from "../grid/shift";
import { docToText, textToDoc } from "./file";
import { renameColumn } from "./ops";
import { resolveOrder } from "./order";
import { partsOf, sheetIds, sheetsOf } from "./workbook";

describe("renameColumnRefs", () => {
  const home = { sheetId: "s_a", from: "prijs", to: "bedrag", home: true };

  it("renames this row, other rows, $ marks and ranges on the home sheet", () => {
    expect(renameColumnRefs("=prijs*2", home)).toBe("=bedrag*2");
    expect(renameColumnRefs("=$prijs@$r_1+prijs@r_2", home)).toBe("=$bedrag@$r_1+bedrag@r_2");
    expect(renameColumnRefs("=SUM(prijs@r_1:prijs@r_9)", home)).toBe("=SUM(bedrag@r_1:bedrag@r_9)");
  });

  it("leaves other columns, functions, defs and plain text alone", () => {
    expect(renameColumnRefs("=prijsx+aantal", home)).toBe("=prijsx+aantal");
    expect(renameColumnRefs("=prijs.btw", home)).toBe("=prijs.btw");
    expect(renameColumnRefs("prijs", home)).toBe("prijs");
  });

  it("only prefixed refs match on another sheet, range ends included", () => {
    const away = { ...home, home: false };
    expect(renameColumnRefs("=prijs@r_1+s_a!prijs@r_1", away)).toBe("=prijs@r_1+s_a!bedrag@r_1");
    expect(renameColumnRefs("=SUM(s_a!prijs@r_1:prijs@r_9)", away)).toBe(
      "=SUM(s_a!bedrag@r_1:bedrag@r_9)",
    );
    expect(renameColumnRefs("=s_b!prijs@r_1", away)).toBe("=s_b!prijs@r_1");
  });

  it("quotes a ref that needs it", () => {
    expect(renameColumnRefs("=prijs@r_1", { ...home, to: "mijn prijs" })).toBe("='mijn prijs'@r_1");
  });
});

describe("renameColumn", () => {
  it("rewrites formulas on every sheet in one step, so the file reads the new ref", () => {
    const doc = new Y.Doc();
    textToDoc(
      [
        "---",
        "sheets:",
        "  - ref: p",
        "    columns: [{ ref: prijs }, { ref: totaal }]",
        "  - ref: q",
        "    columns: [{ ref: x }]",
        "---",
        "prijs,totaal",
        "2,=prijs*2",
        "3,=prijs1+prijs2",
        "---",
        "x",
        "=SUM(p!prijs1:p!prijs2)",
        "",
      ].join("\n"),
      doc,
    );
    const id = sheetIds(doc)[0] as string;
    const p = partsOf(sheetsOf(doc).get(id) as Y.Map<unknown>);
    const colId = resolveOrder(p.colOrder.toArray(), p.colData)[0] as string;
    let updates = 0;
    doc.on("update", () => {
      updates += 1;
    });
    renameColumn({ doc, id }, colId, "bedrag");
    expect(updates).toBe(1);
    const text = docToText(doc);
    expect(text).toContain("=bedrag*2");
    expect(text).toContain("=bedrag1+bedrag2");
    expect(text).toContain("=SUM(p!bedrag1:p!bedrag2)");
    expect(text).not.toContain("prijs");
  });
});
