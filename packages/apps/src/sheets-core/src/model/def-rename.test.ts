import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { docToText, textToDoc } from "./file";
import { renameDefInFormula, setBookDefsRenaming } from "./def-rename";

describe("renameDefInFormula", () => {
  it("renames a value, a list (with its items) and one key", () => {
    const name = { kind: "name", from: "korting", to: "rate" } as const;
    expect(renameDefInFormula("=prijs1*(1+korting)", name)).toBe("=prijs1*(1+rate)");
    expect(renameDefInFormula("=kortingx+SUM(korting)", name)).toBe("=kortingx+SUM(rate)");
    const list = { kind: "name", from: "categorieën", to: "cats" } as const;
    expect(renameDefInFormula("=categorieën.zuivel", list)).toBe("=cats.zuivel");
    const key = { kind: "key", list: "categorieën", from: "zuivel", to: "dairy" } as const;
    expect(renameDefInFormula("=categorieën.zuivel+categorieën.groente", key)).toBe(
      "=categorieën.dairy+categorieën.groente",
    );
  });

  it("leaves functions, column refs and plain text alone", () => {
    const name = { kind: "name", from: "sum", to: "x" } as const;
    expect(renameDefInFormula("=SUM(prijs@r_1)", name)).toBe("=SUM(prijs@r_1)");
    expect(renameDefInFormula("korting", { kind: "name", from: "korting", to: "r" })).toBe(
      "korting",
    );
  });
});

const BOOK = [
  "---",
  "defs:",
  "  korting: 0.05",
  "  categorieën: { groente: Groente, zuivel: Zuivel }",
  "columns:",
  "  - ref: cat",
  "    validate: { list: categorieën }",
  "  - ref: x",
  "---",
  "cat,x",
  "zuivel,=korting*2",
  "groente,=categorieën.zuivel",
  "",
].join("\n");

describe("setBookDefsRenaming", () => {
  it("a key rename moves dropdown picks and formulas, in one update", () => {
    const doc = new Y.Doc();
    textToDoc(BOOK, doc);
    let updates = 0;
    doc.on("update", () => {
      updates += 1;
    });
    setBookDefsRenaming(
      doc,
      { korting: 0.05, categorieën: { groente: "Groente", dairy: "Zuivel" } },
      { kind: "key", list: "categorieën", from: "zuivel", to: "dairy" },
    );
    expect(updates).toBe(1);
    const text = docToText(doc);
    expect(text).toContain("dairy,=korting*2");
    expect(text).toContain("=categorieën.dairy");
  });

  it("a list rename follows in formulas and in the column's validate.list", () => {
    const doc = new Y.Doc();
    textToDoc(BOOK, doc);
    setBookDefsRenaming(
      doc,
      { korting: 0.05, cats: { groente: "Groente", zuivel: "Zuivel" } },
      { kind: "name", from: "categorieën", to: "cats" },
    );
    const text = docToText(doc);
    expect(text).toContain("list: cats");
    expect(text).toContain("=cats.zuivel");
  });

  it("without a rename the cells keep their text", () => {
    const doc = new Y.Doc();
    textToDoc(BOOK, doc);
    setBookDefsRenaming(doc, { rate: 0.05, categorieën: { groente: "G", zuivel: "Z" } });
    expect(docToText(doc)).toContain("=korting*2");
  });
});
