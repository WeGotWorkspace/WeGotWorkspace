import { describe, expect, it } from "vitest";
import { looseBoolean, planPaste } from "./paste";

describe("yes / no paste (#2658)", () => {
  it("reads true, yes, 1, false, no, 0 in any case and leaves other text alone", () => {
    expect(["TRUE", "Yes", "1", " no ", "0", "False", "maybe", ""].map(looseBoolean)).toEqual([
      "true",
      "true",
      "true",
      "false",
      "false",
      "false",
      "maybe",
      "",
    ]);
  });

  it("converts only in yes / no columns", () => {
    const ctx = {
      colRefs: ["a", "b"],
      rowIds: ["r1", "r2"],
      rowIndex: new Map(),
      docId: "d",
      isCheckCol: (c: number) => c === 1,
      toId: (t: string) => t,
      refAt: () => null,
    } as unknown as Parameters<typeof planPaste>[2];
    const plan = planPaste(
      {
        kind: "text",
        rows: [
          [{ text: "1" }, { text: "yes" }],
          [{ text: "0" }, { text: "no" }],
        ],
      },
      { r1: 0, c1: 0, r2: 0, c2: 0 },
      ctx,
      { valuesOnly: false, commaDecimal: false },
    );
    expect(plan?.block).toEqual([
      ["1", "true"],
      ["0", "false"],
    ]);
  });
});
