import { CELL_META_FIELDS, type CellMeta } from "../model/cell-meta";
import { coveredCells } from "../model/merges";
import { patchCellMeta } from "../model/cell-meta-ops";
import { inRange, type Range } from "./selection";
import type { YcsvClip } from "./clipboard";
import { rowSpan } from "./paste";

type SheetRef = Parameters<typeof patchCellMeta>[0];
type Ids = { rowIds: readonly string[]; colIds: readonly string[] };

/**
 * Types, formats and original formulas travel with pasted cells (§3.7): the pasted block
 * takes the copied cells' overrides (or none), and a cut leaves none behind.
 */
export function pasteCellMeta(
  sheet: SheetRef,
  clip: YcsvClip,
  snap: Ids,
  at: { r: number; c: number },
  size: { h: number; w: number },
  clearSource: Range | null | undefined,
): void {
  const dest = { r1: at.r, c1: at.c, r2: at.r + size.h - 1, c2: at.c + size.w - 1 };
  const want = new Map<string, CellMeta | null>();
  const key = (r: number, c: number) => `${snap.rowIds[r] ?? ""}:${snap.colIds[c] ?? ""}`;
  if (clearSource && clip.cut)
    for (const r of clip.rows?.length === clip.cells.length
      ? clip.rows
      : rowSpan(clearSource.r1, clearSource.r2))
      for (let c = clearSource.c1; c <= clearSource.c2; c += 1)
        if (!inRange(dest, r, c)) want.set(key(r, c), null);
  const rows = clip.meta?.length ?? 0;
  for (let i = 0; i < size.h; i += 1)
    for (let j = 0; j < size.w; j += 1)
      want.set(
        key(at.r + i, at.c + j),
        rows ? (clip.meta?.[i % rows]?.[j % (clip.meta?.[0]?.length || 1)] ?? null) : null,
      );
  const covered = coveredCells(sheet);
  const cells = [...want.keys()]
    .filter((k) => !covered.has(k))
    .map((k) => {
      const [rowId = "", colId = ""] = k.split(":");
      return { rowId, colId };
    })
    .filter((cell) => cell.rowId && cell.colId);
  patchCellMeta(sheet, cells, (cell) =>
    Object.fromEntries(
      CELL_META_FIELDS.map((field) => [field, want.get(`${cell.rowId}:${cell.colId}`)?.[field]]),
    ),
  );
}
