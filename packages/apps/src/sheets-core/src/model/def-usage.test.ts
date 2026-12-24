import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { textToDoc } from "./file";
import { defUsage } from "./def-usage";

describe("defUsage", () => {
  it("counts formulas that name a def and dropdown picks from a list", () => {
    const doc = new Y.Doc();
    textToDoc(
      [
        "---",
        "defs:",
        "  korting: 0.05",
        "  categorieën: { groente: Groente, zuivel: Zuivel }",
        "columns:",
        "  - ref: cat",
        "    validate: { list: categorieën }",
        "  - ref: prijs",
        "  - ref: x",
        "---",
        "cat,prijs,x",
        "groente,2,=prijs1*(1+korting)",
        "zuivel,3,=korting+korting",
        "groente,4,=categorieën.zuivel",
        "",
      ].join("\n"),
      doc,
    );
    const usage = defUsage(doc);
    expect(usage.get("korting")).toBe(2);
    expect(usage.get("categorieën.groente")).toBe(2);
    expect(usage.get("categorieën.zuivel")).toBe(2);
    expect(usage.get("categorieën")).toBe(4);
  });
});
