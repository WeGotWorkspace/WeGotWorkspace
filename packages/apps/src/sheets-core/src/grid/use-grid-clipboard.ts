import { useCallback, type ClipboardEvent } from "react";
import { readIncoming, toHtml, toTsv, type Incoming, type YcsvClip } from "./clipboard";
import { insertColumns, insertRows, LOCAL, writeCells, type CellWrite } from "./grid-ops";
import { planPaste } from "./paste";
import { inRange, isWholeCols, isWholeRows, lastRange, type Range } from "./selection";
import { readSnap } from "./snapshot";
import { fileRef, MOD, showValue, valueToString } from "./sheet-grid-util";
import type { AssistCtx } from "./sheet-grid-context";

/** Copy and cut, from the keyboard and from the menu. */
export function useClipboardCopy(g: AssistCtx) {
  const {
    book,
    bounds,
    clipRef,
    coarse,
    columns,
    doc,
    editRef,
    flash,
    focusGrid,
    say,
    selRef,
    setAnts,
    sheetId,
    valueAt,
  } = g;
  // ---- clipboard -------------------------------------------------------------
  const buildClip = useCallback(
    (cut: boolean): { clip: YcsvClip; display: string[][] } | null => {
      const s = selRef.current;
      if (s.ranges.length > 1) {
        flash("Copy works on one range at a time.");
        return null;
      }
      const range = lastRange(s);
      const snap = readSnap(book, sheetId);
      const cells: string[][] = [];
      const vals: string[][] = [];
      const display: string[][] = [];
      for (let r = range.r1; r <= range.r2; r += 1) {
        const rc: string[] = [];
        const rv: string[] = [];
        const rd: string[] = [];
        for (let c = range.c1; c <= range.c2; c += 1) {
          rc.push(snap.raw(r, c));
          const v = valueAt(r, c);
          rv.push(valueToString(v));
          const col = columns[c];
          rd.push(v === undefined || !col ? "" : showValue(v, col));
        }
        cells.push(rc);
        vals.push(rv);
        display.push(rd);
      }
      const clip: YcsvClip = {
        v: 1,
        cells,
        values: vals,
        origin: { r: range.r1, c: range.c1 },
        doc: doc.guid,
        wholeRows: isWholeRows(range, bounds),
        wholeCols: isWholeCols(range, bounds),
        cut,
      };
      return { clip, display };
    },
    [doc, valueAt, columns, bounds, flash],
  );

  const onCopyOrCut = useCallback(
    (event: ClipboardEvent<HTMLInputElement>, cut: boolean) => {
      if (editRef.current) return;
      event.preventDefault();
      const built = buildClip(cut);
      if (!built) return;
      event.clipboardData.setData("text/plain", toTsv(built.display));
      event.clipboardData.setData("text/html", toHtml(built.display, built.clip));
      clipRef.current = built.clip;
      setAnts(lastRange(selRef.current));
      say(cut ? "Cut" : "Copied");
    },
    [buildClip],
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
    [buildClip, flash, focusGrid, coarse],
  );

  return { buildClip, onCopyOrCut, copyFromMenu };
}

/** Paste, from the keyboard and from the menu. */
export function useClipboardPaste(g: AssistCtx) {
  const {
    book,
    clipRef,
    coarse,
    columns,
    doc,
    editRef,
    flash,
    focusGrid,
    say,
    selRef,
    setAnts,
    setSel,
    sheet,
    sheetId,
    valuesOnlyNext,
  } = g;
  const doPaste = useCallback(
    (incoming: Incoming | null, valuesOnly: boolean, insert: "rows" | "cols" | null = null) => {
      if (!incoming) return;
      const target = lastRange(selRef.current);
      const commaDecimal = (columns[target.c1]?.locale ?? navigator.language).startsWith("nl");
      let pasted: Range | null = null;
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
        if (!plan) return;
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
          for (let r = src.r1; r <= src.r2; r += 1)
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
        pasted = dest;
      }, LOCAL);
      if (pasted) {
        const p = pasted as Range;
        setSel({ active: { r: p.r1, c: p.c1 }, anchor: { r: p.r1, c: p.c1 }, ranges: [p] });
        if (clipRef.current?.cut) {
          clipRef.current = null;
          setAnts(null);
        }
        say(`Pasted ${p.r2 - p.r1 + 1} by ${p.c2 - p.c1 + 1}`);
      }
    },
    [doc, columns],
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
    [doPaste],
  );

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
    [doPaste, flash, focusGrid, coarse],
  );

  return { doPaste, onPaste, pasteFromMenu };
}
