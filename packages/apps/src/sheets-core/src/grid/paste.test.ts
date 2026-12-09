import { describe, expect, it } from "vitest";
import { looseBoolean, pasteHitsRows, planPaste } from "./paste";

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

  describe("inside the app", () => {
    // The target column is yes/no unless the override that lands says otherwise.
    const ctx = (columnIsCheck: boolean) =>
      ({
        colRefs: ["a"],
        rowIds: ["r1"],
        rowIndex: new Map(),
        docId: "d",
        isCheckCell: (_r: number, _c: number, landed?: { override: { type?: string } | null }) =>
          landed
            ? landed.override?.type
              ? landed.override.type === "boolean"
              : columnIsCheck
            : columnIsCheck,
        toId: (t: string) => t,
        refAt: () => null,
      }) as unknown as Parameters<typeof planPaste>[2];
    const incoming = (meta?: unknown) =>
      ({
        kind: "ycsv",
        clip: {
          v: 1,
          cells: [["yes"]],
          values: [["yes"]],
          origin: { r: 0, c: 5 },
          doc: "d",
          ...(meta ? { meta } : {}),
        },
        grid: [["yes"]],
      }) as unknown as Parameters<typeof planPaste>[0];
    const target = { r1: 0, c1: 0, r2: 0, c2: 0 };
    const plan = (i: Parameters<typeof planPaste>[0], check: boolean, valuesOnly = false) =>
      planPaste(i, target, ctx(check), { valuesOnly, commaDecimal: false })?.block;

    it("follows the column when the copy carries no type", () => {
      expect(plan(incoming(), true)).toEqual([["true"]]);
      expect(plan(incoming(), false)).toEqual([["yes"]]);
    });

    it("follows the source override that lands", () => {
      expect(plan(incoming([[{ type: "boolean" }]]), false)).toEqual([["true"]]);
      expect(plan(incoming([[{ type: "string" }]]), true)).toEqual([["yes"]]);
    });

    it("values only follows the target cell's current type", () => {
      expect(plan(incoming([[{ type: "string" }]]), true, true)).toEqual([["true"]]);
      expect(plan(incoming([[{ type: "boolean" }]]), false, true)).toEqual([["yes"]]);
    });
  });
});

describe("clip with a filtered row left out", () => {
  const ctx = {
    colRefs: ["a"],
    rowIds: ["r0", "r1", "r2"],
    rowIndex: new Map(),
    docId: "d",
    toId: (t: string) => t,
    refAt: () => null,
  } as unknown as Parameters<typeof planPaste>[2];
  const clip = (cut: boolean, cells: string[][]) =>
    ({
      kind: "ycsv",
      grid: cells,
      clip: { v: 1, cells, values: cells, origin: { r: 0, c: 0 }, rows: [0, 2], doc: "d", cut },
    }) as unknown as Parameters<typeof planPaste>[0];

  it("clears exactly the copied source rows on a cut", () => {
    const plan = planPaste(clip(true, [["x"], ["y"]]), { r1: 5, c1: 3, r2: 5, c2: 3 }, ctx, {
      valuesOnly: false,
      commaDecimal: false,
    });
    expect(plan?.clearRows).toEqual([0, 2]);
  });

  it("shifts a formula from its recorded source row", () => {
    const shiftCtx = {
      ...ctx,
      rowIds: ["r0", "r1", "r2", "r3", "r4", "r5", "r6", "r7"],
      rowIndex: new Map(["r0", "r1", "r2", "r3", "r4", "r5", "r6", "r7"].map((id, i) => [id, i])),
    } as unknown as Parameters<typeof planPaste>[2];
    const plan = planPaste(
      clip(false, [["x"], ["=a@r0"]]),
      { r1: 5, c1: 0, r2: 5, c2: 0 },
      shiftCtx,
      {
        valuesOnly: false,
        commaDecimal: false,
      },
    );
    // Source row 2 lands on row 6: four rows down, not five (row 1 is not the source).
    expect(plan?.block).toEqual([["x"], ["=a@r4"]]);
    expect(plan?.clearRows).toBeUndefined();
  });
});

describe("paste across rows the filter hides", () => {
  const hidden = (r: number) => r === 3;
  it("is refused when a landing row is filtered away", () => {
    expect(pasteHitsRows(2, 3, hidden)).toBe(true);
  });
  it("is allowed when the landing rows are all visible", () => {
    expect(pasteHitsRows(0, 3, hidden)).toBe(false);
    expect(pasteHitsRows(4, 3, hidden)).toBe(false);
  });
});
