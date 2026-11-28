import { useCallback, useLayoutEffect, useRef } from "react";
import { fillSeries } from "./fill";
import { LOCAL, setColumnWidth, writeCells, type CellWrite } from "./grid-ops";
import { lastRange, type Range } from "./selection";
import { shiftFormula } from "./shift";
import { readSnap } from "./snapshot";
import { showValue, textWidth } from "./sheet-grid-util";
import type { AssistCtx } from "./sheet-grid-context";

/** Clear and fill (handle drag, double-click, Cmd/Ctrl+D and +R). */
export function useFillOps(g: AssistCtx) {
  const { book, doc, say, selRef, setSel, sheet, sheetId } = g;
  // ---- mutations -------------------------------------------------------------
  const clearRanges = useCallback(
    (ranges: Range[]) => {
      const snap = readSnap(book, sheetId);
      const writes: CellWrite[] = [];
      for (const range of ranges) {
        for (let r = range.r1; r <= range.r2; r += 1) {
          for (let c = range.c1; c <= range.c2; c += 1) {
            if (snap.raw(r, c) !== "")
              writes.push({ rowId: snap.rowIds[r] ?? "", colId: snap.colIds[c] ?? "", value: "" });
          }
        }
      }
      writeCells(sheet, writes);
      say(
        writes.length
          ? `Cleared ${writes.length === 1 ? "1 cell" : `${writes.length} cells`}`
          : "Nothing to clear",
      );
    },
    [doc, say],
  );

  const applyFill = useCallback(
    (src: Range, target: Range, increment: boolean) => {
      const snap = readSnap(book, sheetId);
      const ctx = { colRefs: snap.colRefs, rowIds: snap.rowIds, rowIndex: snap.rowIndex };
      const writes: CellWrite[] = [];
      const put = (r: number, c: number, value: string) => {
        const rowId = snap.rowIds[r];
        const colId = snap.colIds[c];
        if (rowId && colId) writes.push({ rowId, colId, value });
      };
      const n = src.r2 - src.r1 + 1;
      const m = src.c2 - src.c1 + 1;
      if (target.r2 > src.r2 || target.r1 < src.r1) {
        const down = target.r2 > src.r2;
        const k = down ? target.r2 - src.r2 : src.r1 - target.r1;
        const positions = Array.from({ length: k }, (_, i) => (down ? n + i : -1 - i));
        for (let c = src.c1; c <= src.c2; c += 1) {
          const source = Array.from({ length: n }, (_, i) => snap.raw(src.r1 + i, c));
          const out = fillSeries(source, positions, (f, steps) => shiftFormula(f, steps, 0, ctx), {
            increment,
          });
          out.forEach((v, i) => put(src.r1 + (positions[i] ?? 0), c, v));
        }
      } else if (target.c2 > src.c2 || target.c1 < src.c1) {
        const right = target.c2 > src.c2;
        const k = right ? target.c2 - src.c2 : src.c1 - target.c1;
        const positions = Array.from({ length: k }, (_, i) => (right ? m + i : -1 - i));
        for (let r = src.r1; r <= src.r2; r += 1) {
          const source = Array.from({ length: m }, (_, j) => snap.raw(r, src.c1 + j));
          const out = fillSeries(source, positions, (f, steps) => shiftFormula(f, 0, steps, ctx), {
            increment,
          });
          out.forEach((v, i) => put(r, src.c1 + (positions[i] ?? 0), v));
        }
      }
      writeCells(sheet, writes);
      setSel((s) => ({ ...s, anchor: { r: target.r1, c: target.c1 }, ranges: [target] }));
      say(`Filled ${writes.length === 1 ? "1 cell" : `${writes.length} cells`}`);
    },
    [doc, say],
  );

  /** Double-click on the fill handle: fill down as far as the neighbouring column has data. */
  const fillDownToNeighbour = useCallback(() => {
    const src = lastRange(selRef.current);
    const snap = readSnap(book, sheetId);
    const filled = (r: number, c: number) =>
      c >= 0 && c < snap.colIds.length && snap.raw(r, c) !== "";
    const neighbour = filled(src.r2 + 1, src.c1 - 1)
      ? src.c1 - 1
      : filled(src.r2 + 1, src.c2 + 1)
        ? src.c2 + 1
        : -1;
    if (neighbour < 0) return;
    let end = src.r2;
    while (end + 1 < snap.rowIds.length && filled(end + 1, neighbour)) end += 1;
    if (end > src.r2) applyFill(src, { ...src, r2: end }, false);
  }, [doc, applyFill]);

  /** Cmd/Ctrl+D and +R: copy the first row/column of the range into the rest (Excel). */
  const fillCopy = useCallback(
    (axis: "down" | "right") => {
      const range = lastRange(selRef.current);
      const snap = readSnap(book, sheetId);
      const ctx = { colRefs: snap.colRefs, rowIds: snap.rowIds, rowIndex: snap.rowIndex };
      const writes: CellWrite[] = [];
      if (axis === "down") {
        const srcRow = range.r1 === range.r2 ? range.r1 - 1 : range.r1;
        if (srcRow < 0) return;
        for (let r = srcRow + 1; r <= range.r2; r += 1)
          for (let c = range.c1; c <= range.c2; c += 1) {
            const v = snap.raw(srcRow, c);
            writes.push({
              rowId: snap.rowIds[r] ?? "",
              colId: snap.colIds[c] ?? "",
              value: shiftFormula(v, r - srcRow, 0, ctx),
            });
          }
      } else {
        const srcCol = range.c1 === range.c2 ? range.c1 - 1 : range.c1;
        if (srcCol < 0) return;
        for (let r = range.r1; r <= range.r2; r += 1)
          for (let c = srcCol + 1; c <= range.c2; c += 1) {
            const v = snap.raw(r, srcCol);
            writes.push({
              rowId: snap.rowIds[r] ?? "",
              colId: snap.colIds[c] ?? "",
              value: shiftFormula(v, 0, c - srcCol, ctx),
            });
          }
      }
      writeCells(sheet, writes);
      say(
        writes.length
          ? `Filled ${axis} ${writes.length === 1 ? "1 cell" : `${writes.length} cells`}`
          : "Nothing to fill",
      );
    },
    [doc, say],
  );

  return { clearRanges, applyFill, fillDownToNeighbour, fillCopy };
}

/** Fit column widths to content; keep the Add row button in view after adding. */
export function useAutoFit(g: AssistCtx) {
  const { columns, doc, rowCount, rows, scrollerRef, sheet, valueAt } = g;
  // ---- row / column ops ------------------------------------------------------
  const autoFit = useCallback(
    (cs: number[]) => {
      doc.transact(() => {
        for (const c of cs) {
          const col = columns[c];
          if (!col) continue;
          let w =
            textWidth(col.name ?? col.ref, "500 14px system-ui") +
            textWidth(col.name && col.name !== col.ref ? col.ref : "", "11px system-ui") +
            32;
          for (let r = 0; r < rows.length; r += 1) {
            const v = valueAt(r, c);
            if (v === undefined || v === "") continue;
            w = Math.max(w, textWidth(showValue(v, col)) + 18);
          }
          setColumnWidth(sheet, col.colId, Math.max(48, Math.min(600, Math.ceil(w))));
        }
      }, LOCAL);
    },
    [doc, columns, rows, valueAt],
  );

  /** After Add row: once the new row is drawn, scroll to the end so the button stays in view. */
  const revealEnd = useRef(false);
  useLayoutEffect(() => {
    if (!revealEnd.current) return;
    revealEnd.current = false;
    const el = scrollerRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [rowCount]);

  return { autoFit, revealEnd };
}
