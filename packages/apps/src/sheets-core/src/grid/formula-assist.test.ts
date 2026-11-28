import { describe, expect, it } from "vitest";
import { suggest } from "./formula-assist";

const columns = [{ ref: "prijs" }, { ref: "groep", name: "Groep" }];
const defs = {
  korting: 0.1,
  categorieën: { groente: "Groente", zuivel: "Zuivel" },
};

const labels = (draft: string) =>
  suggest(draft, draft.length, columns, defs)?.items.map((item) => item.label) ?? [];

describe("suggest: definitions", () => {
  it("offers a list item by its own key, inserting the whole path", () => {
    const result = suggest("=groen", 6, columns, defs);
    const item = result?.items.find((i) => i.kind === "def");
    expect(item?.insert).toBe("categorieën.groente");
  });

  it("puts whole-path matches before key matches", () => {
    const withList = { ...defs, groei: 0.02 };
    const items = suggest("=gro", 4, columns, withList)?.items.filter((i) => i.kind === "def");
    expect(items?.map((i) => i.label)).toEqual(["groei", "categorieën.groente"]);
  });

  it("still matches the dotted path from the start", () => {
    expect(labels("=categorieën.zu")).toEqual(["categorieën.zuivel"]);
  });

  it("does not match the list name as a key further in", () => {
    expect(labels("=zuivelx")).toEqual([]);
  });
});
