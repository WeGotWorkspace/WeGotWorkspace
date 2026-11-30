import { describe, expect, it } from "vitest";
import { refHighlights, segments, suggest, valueSuggestions } from "./formula-assist";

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

describe("valueSuggestions", () => {
  const values = ["groente", "zuivel", "bakkerij", "dranken"];
  const shown = (draft: string, all = false) =>
    valueSuggestions(draft, values, all)?.items.map((item) => item.label) ?? null;

  it("puts values that start with the draft before values that contain it", () => {
    expect(shown("e")).toEqual(["groente", "zuivel", "bakkerij", "dranken"]);
    expect(shown("ker")).toEqual(["bakkerij"]);
    expect(shown("Dr")).toEqual(["dranken"]);
  });

  it("shows every value for an empty draft, passively", () => {
    const s = valueSuggestions("", values);
    expect(s?.items).toHaveLength(4);
    expect(s?.passive).toBe(true);
  });

  it("lists every value when asked for, even for a finished value", () => {
    expect(shown("zuivel")).toBeNull();
    expect(shown("zuivel", true)).toEqual(values);
    expect(valueSuggestions("zuivel", values, true)?.passive).toBe(false);
  });

  it("leaves formulas and unmatched text alone", () => {
    expect(shown("=SU")).toBeNull();
    expect(shown("xyz")).toBeNull();
  });
});

describe("segments: another sheet's refs", () => {
  const here = (ref: string) => (ref === "B3" ? { r: 2, c: 1 } : null);
  const kinds = (draft: string) =>
    segments(draft, here)
      .filter((seg) => seg.kind !== "op" && seg.kind !== "ws")
      .map(
        (seg) =>
          `${seg.kind}:${seg.text}${seg.kind === "ref" && !seg.target ? " (elsewhere)" : ""}`,
      );

  it("colours `sheet1!B3` as one ref and lights nothing up on this sheet", () => {
    expect(kinds("=sheet1!B3*2")).toEqual(["ref:sheet1!B3 (elsewhere)", "num:2"]);
  });

  it("takes a range on another sheet whole", () => {
    expect(kinds("=SUM(kosten!prijs1:prijs4)")).toEqual([
      "fn:SUM",
      "ref:kosten!prijs1:prijs4 (elsewhere)",
    ]);
  });

  it("still lights up a ref on this sheet", () => {
    expect(kinds("=B3")).toEqual(["ref:B3"]);
  });
});

describe("header refs in the formula bar (#2491)", () => {
  it("a ref to the column names row is a ref, not an unknown name; it lights no cell", () => {
    const resolve = (ident: string) =>
      ident === "prijs0" ? { r: -1, c: 1 } : ident === "prijs3" ? { r: 2, c: 1 } : null;
    const segs = segments("=prijs0+SUM(prijs0:prijs3)", resolve);
    expect(segs.filter((s) => s.kind === "name")).toEqual([]);
    expect(refHighlights(segs).map((h) => h.range)).toEqual([{ r1: 0, c1: 1, r2: 2, c2: 1 }]);
  });
});
