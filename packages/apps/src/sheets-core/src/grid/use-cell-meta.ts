import { useEffect, useState } from "react";
import { CELL_META, type CellMetaMap } from "../model/cell-meta";
import { readCellMeta } from "../model/cell-meta-ops";
import type { SheetView } from "../model/view";

/** Type, format and original-formula overrides keyed `rowId:colId` (see model/cell-meta). */
export function useCellMeta(sheet: Parameters<typeof readCellMeta>[0], view: SheetView) {
  const [cellMeta, setCellMeta] = useState<CellMetaMap>(() => readCellMeta(sheet));
  useEffect(() => {
    const meta = view.meta;
    const read = (event?: { keysChanged: Set<string> }) => {
      if (!event || event.keysChanged.has(CELL_META)) setCellMeta(readCellMeta(sheet));
    };
    read();
    meta.observe(read);
    return () => meta.unobserve(read);
  }, [view, sheet]);
  return cellMeta;
}
