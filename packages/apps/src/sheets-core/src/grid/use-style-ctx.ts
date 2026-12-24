import { useMemo } from "react";
import type { GridCore } from "./use-grid-core";
import { checksOf, makeStyleContext } from "./style-formula";

/** Conditional formatting reads other cells: one context per data change, not per row. */
export function useStyleCtx(g: GridCore) {
  const { values, columns, rows, defs, ruleAt, cellMeta } = g;
  return useMemo(
    () => makeStyleContext(values, columns, rows, defs, checksOf(ruleAt, columns, rows, cellMeta)),
    [values, columns, rows, defs, ruleAt, cellMeta],
  );
}
