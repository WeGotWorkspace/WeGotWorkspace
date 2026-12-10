// Writes (clear, fill) and the clipboard for the SheetGrid.
import { useCallback, type ClipboardEvent } from "react";
import { readIncoming, toHtml, toTsv, type Incoming, type YcsvClip } from "./clipboard";
import { planFill, planFillCopy } from "./fill-plan";
import { detectHeader } from "../ycsv/header";
import {
  hasColumnNames,
  sheetIsEmpty,
  insertColumns,
  insertRows,
  LOCAL,
  writeCells,
  type CellWrite,
} from "./grid-ops";
import { pasteBlocked, planPaste, rowSpan } from "./paste";
import {
  inRange,
  isWholeCols,
  mergeAnchor,
  isWholeRows,
  lastRange,
  type Cell,
  type Range,
} from "./selection";
import {
  firstShownRow,
  insertColOutsideMerges,
  insertRowOutsideMerges,
  mergeAt,
  wholeMergeAsCell,
} from "../model/merges";
import type { SheetRef } from "../model/ops";
import { cellColumn, type CellMeta } from "../model/cell-meta";
import { readCellMeta } from "../model/cell-meta-ops";
import { pasteCellMeta } from "./paste-meta";
import { readSnap } from "./snapshot";
import { isCheckCell, isCheckRaw } from "./checkbox-pointer";
import { MOD, fileRef, showValue, valueToString } from "./grid-shared";
import type { GridCore } from "./use-grid-core";
import type { GridEditing } from "./use-grid-editing";

/** Where a paste lands: rows or columns inserted inside a merge would be covered by it, so they go before it. */
function pasteTarget(sheet: SheetRef, picked: Range, insert: "rows" | "cols" | null): Range {
  if (insert === "rows") return { ...picked, r1: insertRowOutsideMerges(sheet, picked.r1) };
  if (insert === "cols") return { ...picked, c1: insertColOutsideMerges(sheet, picked.c1) };
  return picked;
}

export function useGridEditsPart1(g: GridCore & GridEditing) {
  const {
    act,
    blockedWrite,
    bounds,
    book,
    cellMeta,
    columns,
    doc,
    filteredRef,
    say,
    selRef,
    setSel,
    sheet,
    sheetId,
  } = g;
  // Rows the person's filter hides are left alone by clear, fill and checkbox toggle (#2654).
  // A merge whose top row is filtered away is shown from its first shown row: its top-left cell
  // is still edited as long as some row of the merge is shown.
  // "Shown" means outside every hidden row, Hide rows too: a merge that is not drawn stays alone.
  const filteredAway = (r: number, c = -1) => {
    if (!filteredRef.current.has(r)) return false;
    if (c < 0) return true;
    const m = mergeAt(bounds.merges, r, c);
    if (!m || m.r1 !== r || m.c1 !== c) return true;
    return firstShownRow(m, (i) => !!bounds.hiddenRows?.has(i)) < 0;
  };
  // ---- mutations -------------------------------------------------------------
  const clearRanges = useCallback(
    (ranges: Range[]) => {
      if (blockedWrite()) return;
      const snap = readSnap(book, sheetId);
      const writes: CellWrite[] = [];
      for (const range of ranges) {
        for (let r = range.r1; r <= range.r2; r += 1) {
          for (let c = range.c1; c <= range.c2; c += 1) {
            if (filteredAway(r, c)) continue;
            if (snap.raw(r, c) !== "")
              writes.push({ rowId: snap.rowIds[r] ?? "", colId: snap.colIds[c] ?? "", value: "" });
          }
        }
      }
      writeCells(sheet, writes);
      (writes.length > 1 ? act : say)(
        writes.length
          ? `Cleared ${writes.length === 1 ? "1 cell" : `${writes.length} cells`}`
          : "Nothing to clear",
      );
    },
    [doc, say, bounds],
  );
  const applyFill = useCallback(
    (src: Range, target: Range, increment: boolean) => {
      if (blockedWrite()) return;
      const snap = readSnap(book, sheetId);
      const ctx = { colRefs: snap.colRefs, rowIds: snap.rowIds, rowIndex: snap.rowIndex };
      const writes: CellWrite[] = [];
      const put = (r: number, c: number, value: string) => {
        const rowId = snap.rowIds[r];
        const colId = snap.colIds[c];
        if (rowId && colId && !filteredAway(r)) writes.push({ rowId, colId, value });
      };
      for (const w of planFill(src, target, increment, g.bounds.merges, snap.raw, ctx))
        put(w.r, w.c, w.value);
      writeCells(sheet, writes);
      setSel((s) => ({ ...s, anchor: { r: target.r1, c: target.c1 }, ranges: [target] }));
      act(`Filled ${writes.length === 1 ? "1 cell" : `${writes.length} cells`}`);
    },
    [doc, say, setSel],
  );
  /** Double-click on the fill handle: fill down as far as the neighbouring column has data. */
  const fillDownToNeighbour = useCallback(() => {
    if (blockedWrite()) return;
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
  }, [doc, applyFill, selRef]);
  /** Cmd/Ctrl+D and +R: copy the first row/column of the range into the rest (Excel). */
  const fillCopy = useCallback(
    (axis: "down" | "right") => {
      if (blockedWrite()) return;
      const range = lastRange(selRef.current);
      const snap = readSnap(book, sheetId);
      const ctx = { colRefs: snap.colRefs, rowIds: snap.rowIds, rowIndex: snap.rowIndex };
      const plan = planFillCopy(range, axis, g.bounds.merges, snap.raw, ctx);
      if (!plan) return;
      const writes: CellWrite[] = plan
        .filter((w) => !filteredRef.current.has(w.r))
        .map((w) => ({
          rowId: snap.rowIds[w.r] ?? "",
          colId: snap.colIds[w.c] ?? "",
          value: w.value,
        }));
      writeCells(sheet, writes);
      (writes.length ? act : say)(
        writes.length
          ? `Filled ${axis} ${writes.length === 1 ? "1 cell" : `${writes.length} cells`}`
          : "Nothing to fill",
      );
    },
    [doc, say, selRef],
  );
  /**
   * Space or a click on a checkbox (#2658): flips the cell to the opposite of `at`'s state.
   * Inside a larger selection every yes/no cell follows, so a column is ticked in one go.
   * Formula cells compute their value and stay as they are.
   */
  const toggleChecks = useCallback(
    (at: Cell) => {
      if (blockedWrite()) return;
      const snap = readSnap(book, sheetId);
      const sel = selRef.current;
      const inside = sel.ranges.some(
        (g) => at.r >= g.r1 && at.r <= g.r2 && at.c >= g.c1 && at.c <= g.c2,
      );
      const ranges = inside ? sel.ranges : [{ r1: at.r, c1: at.c, r2: at.r, c2: at.c }];
      const atRaw = snap.raw(at.r, at.c);
      // Text the grid draws as text (not a checkbox) is left alone; formulas compute their own.
      if (!isCheckCell(columns, cellMeta, snap.rowIds[at.r], at.c) || !isCheckRaw(atRaw)) return;
      const next = atRaw === "true" ? "false" : "true";
      const writes: CellWrite[] = [];
      for (const g of ranges)
        for (let r = g.r1; r <= g.r2; r += 1) {
          for (let c = g.c1; c <= g.c2; c += 1) {
            if (filteredAway(r, c)) continue;
            // Covered cells of a merge are not cells: only its top-left one holds the value.
            const m = mergeAt(bounds.merges, r, c);
            if (m && (m.r1 !== r || m.c1 !== c)) continue;
            if (!isCheckCell(columns, cellMeta, snap.rowIds[r], c)) continue;
            const raw = snap.raw(r, c);
            if (!isCheckRaw(raw) || raw === next) continue;
            writes.push({ rowId: snap.rowIds[r] ?? "", colId: snap.colIds[c] ?? "", value: next });
          }
        }
      if (!writes.length) return;
      writeCells(sheet, writes);
      say(
        writes.length > 1
          ? `${writes.length} cells ${next === "true" ? "checked" : "unchecked"}`
          : next === "true"
            ? "Checked"
            : "Unchecked",
      );
    },
    [blockedWrite, book, bounds, cellMeta, columns, say, selRef, sheet, sheetId],
  );
  return { applyFill, clearRanges, fillCopy, fillDownToNeighbour, toggleChecks };
}

type GridEditsPart1 = ReturnType<typeof useGridEditsPart1>;

export function useGridEditsPart2(g: GridCore & GridEditing & GridEditsPart1) {
  const {
    act,
    blockedWrite,
    book,
    bounds,
    cellMeta,
    clipRef,
    columns,
    doc,
    editRef,
    filteredRef,
    flash,
    say,
    selRef,
    setAnts,
    setSel,
    sheet,
    sheetId,
    valueAt,
    valuesOnlyNext,
  } = g;
  // ---- clipboard -------------------------------------------------------------
  const buildClip = useCallback(
    (cut: boolean): { clip: YcsvClip; display: string[][] } | null => {
      const s = selRef.current;
      if (s.ranges.length > 1) {
        flash("Copy works on one range at a time.");
        return null;
      }
      // A range that is exactly one merge is one cell: a 1x1 clip, so a paste does not
      // overwrite the cells beside the target with the merge's empty ones.
      const range = wholeMergeAsCell(lastRange(s), bounds.merges);
      const snap = readSnap(book, sheetId);
      const cells: string[][] = [];
      const vals: string[][] = [];
      const display: string[][] = [];
      const held = readCellMeta(sheet);
      const meta: (CellMeta | null)[][] = [];
      const srcRows: number[] = [];
      for (let r = range.r1; r <= range.r2; r += 1) {
        if (filteredRef.current.has(r)) continue;
        const rm: (CellMeta | null)[] = [];
        const rc: string[] = [];
        const rv: string[] = [];
        const rd: string[] = [];
        for (let c = range.c1; c <= range.c2; c += 1) {
          const a = mergeAnchor({ r, c }, bounds.merges);
          rc.push(snap.raw(a.r, a.c));
          rm.push(held[`${snap.rowIds[a.r]}:${snap.colIds[a.c]}`] ?? null);
          const v = valueAt(a.r, a.c);
          rv.push(valueToString(v));
          const col = columns[a.c];
          rd.push(v === undefined || !col ? "" : showValue(v, col));
        }
        srcRows.push(r);
        meta.push(rm);
        cells.push(rc);
        vals.push(rv);
        display.push(rd);
      }
      const clip: YcsvClip = {
        v: 1,
        cells,
        ...(meta.some((row) => row.some(Boolean)) ? { meta } : null),
        values: vals,
        origin: { r: range.r1, c: range.c1 },
        ...(srcRows.some((r, i) => r !== range.r1 + i) ? { rows: srcRows } : null),
        doc: doc.guid,
        wholeRows: isWholeRows(range, bounds),
        wholeCols: isWholeCols(range, bounds),
        cut,
      };
      return { clip, display };
    },
    [doc, sheet, valueAt, columns, bounds, flash, selRef, filteredRef],
  );
  const onCopyOrCut = useCallback(
    (event: ClipboardEvent<HTMLInputElement>, cut: boolean) => {
      if (editRef.current) return;
      event.preventDefault();
      if (cut && blockedWrite()) return;
      const built = buildClip(cut);
      if (!built) return;
      event.clipboardData.setData("text/plain", toTsv(built.display));
      event.clipboardData.setData("text/html", toHtml(built.display, built.clip));
      clipRef.current = built.clip;
      setAnts(lastRange(selRef.current));
      say(cut ? "Cut" : "Copied");
    },
    [buildClip, clipRef, editRef, selRef, setAnts],
  );
  const doPaste = useCallback(
    (incoming: Incoming | null, valuesOnly: boolean, insert: "rows" | "cols" | null = null) => {
      if (blockedWrite()) return;
      if (!incoming) return;
      const target = pasteTarget(sheet, lastRange(selRef.current), insert);
      const commaDecimal = (columns[target.c1]?.locale ?? navigator.language).startsWith("nl");
      let pasted: Range | null = null;
      let headerLike = false;
      // #2491: a table from outside pasted at A1 of an empty sheet may bring its column names.
      const fromOutside = incoming.kind !== "ycsv" || incoming.clip.doc !== doc.guid;
      const emptyBefore = fromOutside && target.r1 === 0 && !insert && sheetIsEmpty(sheet);
      doc.transact(() => {
        if (insert) {
          const h = incoming.kind === "ycsv" ? incoming.clip.cells.length : incoming.rows.length;
          const w =
            incoming.kind === "ycsv"
              ? (incoming.clip.cells[0]?.length ?? 0)
              : Math.max(...incoming.rows.map((r) => r.length));
          if (insert === "rows") insertRows(sheet, target.r1, h);
          else insertColumns(sheet, target.c1, w);
        }
        let snap = readSnap(book, sheetId);
        const ctx = {
          colRefs: snap.colRefs,
          rowIds: snap.rowIds,
          rowIndex: snap.rowIndex,
          docId: doc.guid,
          isCheckCell: (r: number, c: number, landed?: { override: CellMeta | null }) => {
            if (!landed) return isCheckCell(columns, cellMeta, snap.rowIds[r], c);
            const col = columns[c];
            return !!col && cellColumn(col, landed.override ?? undefined).type === "boolean";
          },
          toId: snap.toId,
          refAt: (r: number, c: number, absRow: boolean, absCol: boolean) => {
            const ref = snap.colRefs[c];
            const rowId = snap.rowIds[r];
            if (!ref || !rowId) return null;
            return `${absCol ? "$" : ""}${fileRef(ref)}@${absRow ? "$" : ""}${rowId}`;
          },
        };
        const effectiveTarget =
          insert === "rows" || insert === "cols"
            ? { ...target, r2: target.r1, c2: target.c1 }
            : target;
        const plan = planPaste(incoming, effectiveTarget, ctx, { valuesOnly, commaDecimal });
        if (!plan || (!insert && pasteBlocked(plan, filteredRef.current, flash))) return;
        const h = plan.block.length;
        const w = plan.block[0]?.length ?? 0;
        // Grow the sheet when the block runs past the edge.
        const needRows = plan.at.r + h - snap.rowIds.length;
        const needCols = plan.at.c + w - snap.colIds.length;
        if (needRows > 0) insertRows(sheet, snap.rowIds.length, needRows);
        if (needCols > 0) insertColumns(sheet, snap.colIds.length, needCols);
        if (needRows > 0 || needCols > 0) snap = readSnap(book, sheetId);
        const writes: CellWrite[] = [];
        const dest = { r1: plan.at.r, c1: plan.at.c, r2: plan.at.r + h - 1, c2: plan.at.c + w - 1 };
        if (plan.clearSource) {
          const src = plan.clearSource;
          for (const r of plan.clearRows ?? rowSpan(src.r1, src.r2))
            for (let c = src.c1; c <= src.c2; c += 1)
              if (!inRange(dest, r, c))
                writes.push({
                  rowId: snap.rowIds[r] ?? "",
                  colId: snap.colIds[c] ?? "",
                  value: "",
                });
        }
        plan.block.forEach((row, i) =>
          row.forEach((value, j) =>
            writes.push({
              rowId: snap.rowIds[plan.at.r + i] ?? "",
              colId: snap.colIds[plan.at.c + j] ?? "",
              value,
            }),
          ),
        );
        writeCells(sheet, writes);
        if (incoming.kind === "ycsv" && !valuesOnly)
          pasteCellMeta(sheet, incoming.clip, snap, plan.at, { h, w }, plan.clearSource);
        pasted = dest;
        headerLike = emptyBefore && !hasColumnNames(sheet) && detectHeader(plan.block);
      }, LOCAL);
      if (pasted) {
        const p = pasted as Range;
        setSel({ active: { r: p.r1, c: p.c1 }, anchor: { r: p.r1, c: p.c1 }, ranges: [p] });
        if (clipRef.current?.cut) {
          clipRef.current = null;
          setAnts(null);
        }
        if (headerLike && g.onPasteHeaderRef.current) g.onPasteHeaderRef.current();
        else act(`Pasted ${p.r2 - p.r1 + 1} by ${p.c2 - p.c1 + 1}`);
      }
    },
    [doc, cellMeta, columns, clipRef, selRef, setAnts, setSel],
  );
  const onPaste = useCallback(
    (event: ClipboardEvent<HTMLInputElement>) => {
      if (editRef.current) return;
      event.preventDefault();
      const html = event.clipboardData.getData("text/html");
      const text = event.clipboardData.getData("text/plain");
      doPaste(readIncoming(html, text), valuesOnlyNext.current);
      valuesOnlyNext.current = false;
    },
    [doPaste, editRef, valuesOnlyNext],
  );
  return { buildClip, doPaste, onCopyOrCut, onPaste };
}

type GridEditsPart2 = ReturnType<typeof useGridEditsPart2>;

export function useGridEditsTail(g: GridCore & GridEditing & GridEditsPart1 & GridEditsPart2) {
  const { buildClip, clipRef, coarse, doPaste, flash, focusGrid, say, selRef, setAnts } = g;
  /** Menu paste: the async Clipboard API (asks permission; Firefox/Safari show their own Paste button). */
  const pasteFromMenu = useCallback(
    async (valuesOnly: boolean, insert: "rows" | "cols" | null = null) => {
      try {
        let html = "";
        let text = "";
        if (navigator.clipboard.read) {
          const items = await navigator.clipboard.read();
          for (const item of items) {
            if (item.types.includes("text/html"))
              html = await (await item.getType("text/html")).text();
            if (item.types.includes("text/plain"))
              text = await (await item.getType("text/plain")).text();
          }
        } else text = await navigator.clipboard.readText();
        doPaste(readIncoming(html, text), valuesOnly, insert);
      } catch {
        // No system clipboard access (no permission, or Safari's Paste callout was
        // dismissed). A copy made in this sheet can still be pasted from memory.
        const clip = clipRef.current;
        if (clip) doPaste({ kind: "ycsv", clip, grid: clip.values }, valuesOnly, insert);
        else
          flash(
            coarse
              ? "Paste is blocked. Allow clipboard access and try again."
              : `Use ${MOD}V to paste. This browser blocks paste from the menu.`,
          );
      }
      focusGrid();
    },
    [doPaste, flash, focusGrid, coarse, clipRef],
  );
  const copyFromMenu = useCallback(
    async (cut: boolean) => {
      const built = buildClip(cut);
      if (!built) return;
      clipRef.current = built.clip;
      setAnts(lastRange(selRef.current));
      try {
        await navigator.clipboard.write([
          new ClipboardItem({
            "text/plain": new Blob([toTsv(built.display)], { type: "text/plain" }),
            "text/html": new Blob([toHtml(built.display, built.clip)], { type: "text/html" }),
          }),
        ]);
        say(cut ? "Cut" : "Copied");
      } catch {
        // The copy still works inside this sheet (clipRef); only other apps miss it.
        flash(
          coarse
            ? "Copied in this sheet only. The browser blocked the system clipboard."
            : `Use ${MOD}C to copy. This browser blocks copy from the menu.`,
        );
      }
      focusGrid();
    },
    [buildClip, flash, focusGrid, coarse, clipRef, selRef, setAnts],
  );
  return {
    applyFill: g.applyFill,
    clearRanges: g.clearRanges,
    copyFromMenu,
    fillCopy: g.fillCopy,
    fillDownToNeighbour: g.fillDownToNeighbour,
    toggleChecks: g.toggleChecks,
    onCopyOrCut: g.onCopyOrCut,
    onPaste: g.onPaste,
    pasteFromMenu,
  };
}

export function useGridEdits(g: GridCore & GridEditing) {
  const p1 = useGridEditsPart1(g);
  const p2 = useGridEditsPart2({ ...g, ...p1 });
  return useGridEditsTail({ ...g, ...p1, ...p2 });
}

export type GridEdits = ReturnType<typeof useGridEdits>;
