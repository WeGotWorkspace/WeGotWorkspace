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
      isCheckCell: (_r: number, c: number) => c === 1,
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

  it("follows a single cell's own type, not the whole column", () => {
    const ctx = {
      colRefs: ["a"],
      rowIds: ["r1", "r2"],
      rowIndex: new Map(),
      docId: "d",
      isCheckCell: (r: number, c: number) => r === 1 && c === 0,
      toId: (t: string) => t,
      refAt: () => null,
    } as unknown as Parameters<typeof planPaste>[2];
    const plan = planPaste(
      { kind: "text", rows: [[{ text: "yes" }], [{ text: "yes" }]] },
      { r1: 0, c1: 0, r2: 0, c2: 0 },
      ctx,
      { valuesOnly: false, commaDecimal: false },
    );
    expect(plan?.block).toEqual([["yes"], ["true"]]);
  });

  it("copies values as they are inside the app, but reads them loosely for values only", () => {
    const ctx = {
      colRefs: ["a"],
      rowIds: ["r1"],
      rowIndex: new Map(),
      docId: "d",
      isCheckCell: () => true,
      toId: (t: string) => t,
      refAt: () => null,
    } as unknown as Parameters<typeof planPaste>[2];
    const clip = {
      v: 1,
      cells: [["yes"]],
      values: [["yes"]],
      origin: { r: 0, c: 5 },
      doc: "d",
    } as const;
    const incoming = { kind: "ycsv", clip, grid: [["yes"]] } as unknown as Parameters<
      typeof planPaste
    >[0];
    const target = { r1: 0, c1: 0, r2: 0, c2: 0 };
    const whole = planPaste(incoming, target, ctx, { valuesOnly: false, commaDecimal: false });
    expect(whole?.block).toEqual([["yes"]]);
    const values = planPaste(incoming, target, ctx, { valuesOnly: true, commaDecimal: false });
    expect(values?.block).toEqual([["true"]]);
  });
});
