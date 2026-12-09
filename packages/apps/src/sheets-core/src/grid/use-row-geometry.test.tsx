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
