import { r1c1ToIdForm, tileSize, type Incoming } from "./clipboard";
import type { CellMeta } from "../model/cell-meta";
import { shiftFormula, type ShiftCtx } from "./shift";
import { sheetsLabels as labels } from "../sheets-labels";

export type PasteCtx = ShiftCtx & {
  docId: string;
  /**
   * A yes/no cell: pasted yes / no / 1 / 0 become true / false there. With `landed`, the paste
   * replaces the cell's override by `landed.override`, so judge the type it will have then.
   */
  isCheckCell?: (r: number, c: number, landed?: { override: CellMeta | null }) => boolean;
  /** File form → id form for formulas typed as text (`=SUM(A1:A3)`). */
  toId: (fileForm: string) => string;
  /** Id-form ref for a position, null when off the sheet. */
  refAt: (r: number, c: number, absRow: boolean, absCol: boolean) => string | null;
};

export type PastePlan = {
  /** Row-major id-form raw values, already tiled. */
  block: string[][];
  at: { r: number; c: number };
  /** Source range to clear after a cut from this document. */
  clearSource?: { r1: number; c1: number; r2: number; c2: number };
  /** The source rows to clear, when the cut clip skipped filtered rows. */
  clearRows?: number[];
  wholeRows: boolean;
  wholeCols: boolean;
};

/** Whether a block of `h` rows from `r` would land on a row the predicate marks (filtered away). */
export const pasteHitsRows = (r: number, h: number, hidden: (r: number) => boolean): boolean =>
  rowSpan(r, r + h - 1).some(hidden);

/**
 * The filter is local, so a paste that would write rows it hides does so unseen: refused, with a
 * message, and nothing is written.
 */
export function pasteBlocked(
  plan: PastePlan,
  filtered: ReadonlySet<number>,
  flash: (text: string) => void,
): boolean {
  if (!pasteHitsRows(plan.at.r, plan.block.length, (r) => filtered.has(r))) return false;
  flash(labels.filterPasteBlocked);
  return true;
}

/** Row indexes r1..r2, inclusive. */
export const rowSpan = (r1: number, r2: number): number[] =>
  Array.from({ length: Math.max(0, r2 - r1 + 1) }, (_, i) => r1 + i);

/**
 * Text from outside: a number with a thousands separator or currency sign becomes
 * a plain number when that is unambiguous. "1.234,50" (nl) and "1,234.50" (en)
 * both read as 1234.5; "2,5" reads as 2.5 only in a comma-decimal locale.
 */
export function looseNumber(text: string, commaDecimal: boolean): string {
  const t = text.replace(/[\s\u00a0€$£]/g, "");
  if (t === "" || !/^[-+]?[\d.,]+$/.test(t)) return text;
  if (/^[-+]?\d+$/.test(t)) return String(Number(t));
  const lastDot = t.lastIndexOf(".");
  const lastComma = t.lastIndexOf(",");
  let normal: string;
  if (lastDot >= 0 && lastComma >= 0) {
    normal = lastComma > lastDot ? t.replaceAll(".", "").replace(",", ".") : t.replaceAll(",", "");
  } else if (lastComma >= 0) {
    const commas = (t.match(/,/g) ?? []).length;
    const after = t.length - lastComma - 1;
    // "3,5" is a decimal everywhere; "1,234" depends on the locale; "1,234,567" groups.
    if (commas > 1) normal = t.replaceAll(",", "");
    else normal = after !== 3 || commaDecimal ? t.replace(",", ".") : t.replace(",", "");
  } else {
    const dots = (t.match(/\./g) ?? []).length;
    const after = t.length - lastDot - 1;
    if (dots > 1) normal = t.replaceAll(".", "");
    else normal = lastDot >= 0 && after === 3 && commaDecimal ? t.replace(".", "") : t;
  }
  const n = Number(normal);
  return Number.isFinite(n) && /^[-+]?\d+(\.\d+)?$/.test(normal) ? String(n) : text;
}

/** Text a yes/no cell understands (#2658): true / yes / 1 / ja and the opposite, any case. */
export function looseBoolean(text: string): string {
  const t = text.trim().toLowerCase();
  if (t === "true" || t === "yes" || t === "1" || t === "ja") return "true";
  if (t === "false" || t === "no" || t === "0" || t === "nee") return "false";
  return text;
}

export function planPaste(
  incoming: Incoming,
  target: { r1: number; c1: number; r2: number; c2: number },
  ctx: PasteCtx,
  opts: { valuesOnly: boolean; commaDecimal: boolean },
): PastePlan | null {
  let block: string[][];
  let clearSource: PastePlan["clearSource"];
  let clearRows: number[] | undefined;
  let wholeRows = false;
  let wholeCols = false;
  const at = { r: target.r1, c: target.c1 };

  if (incoming.kind === "ycsv") {
    const { clip } = incoming;
    wholeRows = !!clip.wholeRows;
    wholeCols = !!clip.wholeCols;
    const sameDoc = clip.doc === ctx.docId;
    const values = clip.values;
    if (opts.valuesOnly || !sameDoc) {
      // Row ids from another document mean nothing here: paste what the cells showed.
      block = values ?? clip.cells;
    } else if (clip.cut) {
      block = clip.cells;
      const h = clip.cells.length;
      const w = clip.cells[0]?.length ?? 0;
      clearSource = {
        r1: clip.origin.r,
        c1: clip.origin.c,
        r2: clip.origin.r + h - 1,
        c2: clip.origin.c + w - 1,
      };
      if (clip.rows?.length === h) clearRows = clip.rows;
    } else {
      block = clip.cells;
    }
  } else {
    block = incoming.rows.map((row, i) =>
      row.map((cell, j) => {
        if (!opts.valuesOnly && cell.r1c1)
          return r1c1ToIdForm(cell.r1c1, { r: at.r + i, c: at.c + j }, ctx.refAt);
        if (cell.num !== undefined) return String(cell.num);
        if (!opts.valuesOnly && cell.text.startsWith("=")) return ctx.toId(cell.text);
        return looseNumber(cell.text, opts.commaDecimal);
      }),
    );
  }

  const h = block.length;
  const w = Math.max(0, ...block.map((row) => row.length));
  if (h === 0 || w === 0) return null;
  const size = tileSize(h, w, target.r2 - target.r1 + 1, target.c2 - target.c1 + 1);
  const ycsvSame =
    incoming.kind === "ycsv" &&
    incoming.clip.doc === ctx.docId &&
    !opts.valuesOnly &&
    !incoming.clip.cut;
  // Text from outside, or values only, lands on the target cell's current type. An in-app paste
  // that carries formats replaces the override (pasteCellMeta, same tiling), so it lands on that.
  const carriesFormat = incoming.kind === "ycsv" && !opts.valuesOnly;
  const meta = incoming.kind === "ycsv" ? incoming.clip.meta : undefined;
  const metaRows = meta?.length ?? 0;
  const origin = incoming.kind === "ycsv" ? incoming.clip.origin : at;
  const srcRows = incoming.kind === "ycsv" ? incoming.clip.rows : undefined;
  const out: string[][] = [];
  for (let i = 0; i < size.rows; i += 1) {
    const row: string[] = [];
    for (let j = 0; j < size.cols; j += 1) {
      const si = i % h;
      const sj = j % w;
      let v = block[si]?.[sj] ?? "";
      if (!v.startsWith("=")) {
        const landed = carriesFormat
          ? {
              override: metaRows
                ? (meta?.[i % metaRows]?.[j % (meta?.[0]?.length || 1)] ?? null)
                : null,
            }
          : undefined;
        if (ctx.isCheckCell?.(at.r + i, at.c + j, landed)) v = looseBoolean(v);
      }
      if (ycsvSame && v.startsWith("=")) {
        // Move the formula from its source cell to this target cell.
        row.push(
          shiftFormula(
            v,
            at.r + i - (srcRows?.[si] ?? origin.r + si),
            at.c + j - (origin.c + sj),
            ctx,
          ),
        );
      } else row.push(v);
    }
    out.push(row);
  }
  return { block: out, at, clearSource, clearRows, wholeRows, wholeCols };
}
