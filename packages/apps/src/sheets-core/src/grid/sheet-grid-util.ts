import { isCellError, type Value } from "../formula/eval";
import { formatValue } from "./format-value";
import { type Range } from "./selection";
import type { SheetGridProps } from "./sheet-grid-types";

export const DEFAULT_W = 120;
export const isMac =
  typeof navigator !== "undefined" && /Mac|iPhone|iPad|iPod/.test(navigator.platform);
export const modKey = (e: { metaKey: boolean; ctrlKey: boolean }) =>
  isMac ? e.metaKey : e.ctrlKey;
export const MOD = isMac ? "⌘" : "Ctrl+";

export const ERROR_HELP: Record<string, string> = {
  "#REF": "Points at a row or column that no longer exists.",
  "#CYCLE": "The formula depends on itself.",
  "#NAME": "Unknown function or name.",
  "#VALUE": "A value has the wrong type for this operation.",
  "#DIV/0": "Division by zero.",
  "#SYNTAX": "The formula cannot be read.",
};

export const BARE = /^[A-Za-z_À-ɏ][A-Za-z0-9_À-ɏ]*$/;
export const fileRef = (ref: string) => (BARE.test(ref) ? ref : `'${ref.replaceAll("'", "''")}'`);

let measureCtx: CanvasRenderingContext2D | null = null;
export function textWidth(
  text: string,
  font = "14px system-ui, -apple-system, 'Segoe UI', sans-serif",
): number {
  if (!measureCtx) measureCtx = document.createElement("canvas").getContext("2d");
  if (!measureCtx) return text.length * 7;
  measureCtx.font = font;
  return measureCtx.measureText(text).width;
}

export function rangeLabel(range: Range, colRef: (c: number) => string): string {
  const a = `${colRef(range.c1)}${range.r1 + 1}`;
  if (range.r1 === range.r2 && range.c1 === range.c2) return a;
  return `${a}:${colRef(range.c2)}${range.r2 + 1}`;
}

/** Excel's "General": a computed number in an untyped column shows at most 12 significant digits. */
export function showValue(value: Value, col: Parameters<typeof formatValue>[1]): string {
  if (typeof value === "number" && (!col.type || col.type === "string"))
    return String(Number(value.toPrecision(12)));
  return formatValue(value, col);
}

export function valueToString(value: Value | undefined): string {
  if (value === undefined) return "";
  if (isCellError(value)) return `${value}!`;
  return String(value);
}

/** SheetGrid's props with their defaults applied (the grid context starts from these). */
export function gridProps({
  book,
  sheetId,
  values: valueSource,
  undo,
  onStepElsewhere,
  initialSel,
  height = "100%",
  onSelectionChange,
  onStatusChange,
  showStatus = true,
  awareness,
  user,
  focusModel = "descendant",
  announceRemoteEdits = true,
  remoteWindowMs = 10_000,
  autoFocus = false,
  touchVariant = "a",
  topInset: chromeInset = 0,
  overscan,
  onRendered,
}: SheetGridProps) {
  return {
    book,
    sheetId,
    valueSource,
    undo,
    onStepElsewhere,
    initialSel,
    height,
    onSelectionChange,
    onStatusChange,
    showStatus,
    awareness,
    user,
    focusModel,
    announceRemoteEdits,
    remoteWindowMs,
    autoFocus,
    touchVariant,
    chromeInset,
    overscan,
    onRendered,
  };
}
