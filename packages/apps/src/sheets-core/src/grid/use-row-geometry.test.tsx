/** @vitest-environment jsdom */
import { renderHook } from "@testing-library/react";
import * as Y from "yjs";
import { describe, expect, it } from "vitest";
import type { SheetColumn } from "../model/view";
import { useRowGeometry } from "./use-row-geometry";

const ROW_H = 36;
const text = "Amsterdam Rotterdam";

function column(colId: string, over: Partial<SheetColumn> = {}): SheetColumn {
  return { colId, ref: colId, ...over } as SheetColumn;
}

function heightOfFirstRow(columns: SheetColumn[], cellStyles: Record<string, { wrap?: boolean }>) {
  // Stable inputs: the hook keeps state keyed on them, so fresh objects each render would loop.
  const view = { meta: new Y.Doc().getMap("meta"), rowIds: ["r1", "r2"] };
  const values = new Map<string, unknown>([["a@r1", text]]);
  const widths = columns.map((col) => (col.hidden ? 0 : 120));
  const hiddenRows = new Set<number>();
  const { result } = renderHook(() =>
    useRowGeometry({
      view,
      columns,
      cellStyles,
      values: values as never,
      widths,
      zoom: 1,
      rowH: ROW_H,
      hiddenRows,
    }),
  );
  return result.current.geo.height(0);
}

describe("wrapped text in a hidden column", () => {
  it("does not make the row taller (column-level wrap)", () => {
    const columns = [column("a", { hidden: true, style: { wrap: true } })];
    expect(heightOfFirstRow(columns, {})).toBe(ROW_H);
  });

  it("does not make the row taller (cell-level wrap)", () => {
    const columns = [column("a", { hidden: true })];
    expect(heightOfFirstRow(columns, { "r1:a": { wrap: true } })).toBe(ROW_H);
  });

  it("still grows the row when the column is visible and narrow", () => {
    const columns = [column("a", { style: { wrap: true } })];
    expect(heightOfFirstRow(columns, {})).toBeGreaterThanOrEqual(ROW_H);
  });
});

describe("wrapped text in a merge (#2660)", () => {
  const rowsOf = (merges: { r1: number; c1: number; r2: number; c2: number }[]) => {
    const columns = ["a", "b", "c", "d"].map((id) => column(id, { style: { wrap: true } }));
    const view = { meta: new Y.Doc().getMap("meta"), rowIds: ["r1", "r2"] };
    const values = new Map<string, unknown>([["a@r1", text.repeat(4)]]);
    const widths = columns.map(() => 120);
    const hiddenRows = new Set<number>();
    const { result } = renderHook(() =>
      useRowGeometry({
        view,
        columns,
        cellStyles: {},
        values: values as never,
        widths,
        zoom: 1,
        rowH: ROW_H,
        hiddenRows,
        merges,
      }),
    );
    return [result.current.geo.height(0), result.current.geo.height(1)];
  };

  it("measures the top-left cell over the merged width, not column A", () => {
    const [plain] = rowsOf([]);
    const [merged] = rowsOf([{ r1: 0, c1: 0, r2: 0, c2: 3 }]);
    expect(merged).toBeLessThan(plain as number);
  });

  it("gives a multi-row merge only what its rows still lack", () => {
    const [first, second] = rowsOf([{ r1: 0, c1: 0, r2: 1, c2: 0 }]);
    expect(first).toBe(ROW_H);
    expect(second).toBeGreaterThanOrEqual(ROW_H);
  });
});
