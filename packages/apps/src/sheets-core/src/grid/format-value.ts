import type { ColumnType } from "../ycsv/types";
import { isCellError, type Value } from "../formula/eval";
import { serialText } from "../formula/functions";

const cache = new Map<string, Intl.NumberFormat | Intl.DateTimeFormat>();
let formatMisses = 0;

function fmt<T>(key: string, make: () => T): T {
  let f = cache.get(key) as T | undefined;
  if (!f) {
    formatMisses += 1;
    f = make();
    cache.set(key, f as never);
  }
  return f;
}

export function formatCacheStats(): { entries: number; misses: number } {
  return { entries: cache.size, misses: formatMisses };
}

type FormatColumn = {
  type?: ColumnType;
  currency?: string;
  locale?: string;
  minimumFractionDigits?: number;
  maximumFractionDigits?: number;
  dateStyle?: "full" | "long" | "medium" | "short";
  timeStyle?: "full" | "long" | "medium" | "short";
};

function digits(col: FormatColumn): {
  minimumFractionDigits?: number;
  maximumFractionDigits?: number;
} {
  const out: { minimumFractionDigits?: number; maximumFractionDigits?: number } = {};
  if (col.minimumFractionDigits !== undefined)
    out.minimumFractionDigits = col.minimumFractionDigits;
  if (col.maximumFractionDigits !== undefined)
    out.maximumFractionDigits = Math.max(col.maximumFractionDigits, col.minimumFractionDigits ?? 0);
  return out;
}

/**
 * How an error shows in a cell (spec §8.7, Excel's spelling): the engine's codes stay short
 * (`#CYCLE`), the cell says `#CIRC!`, `#VALUE!`, `#NAME?`.
 */
const ERROR_TEXT: Record<string, string> = {
  "#CYCLE": "#CIRC!",
  "#NAME": "#NAME?",
  "#N/A": "#N/A",
};
export const errorText = (code: string): string => ERROR_TEXT[code] ?? `${code}!`;

/** Spec §6: Intl formatting from the column's options. Never changes the stored value. */
export function formatValue(value: Value, col: FormatColumn): string {
  if (isCellError(value)) return errorText(value);
  if (col.type === "currency" || col.type === "percent" || col.type === "number") {
    if (typeof value !== "number") return String(value);
    const d = digits(col);
    const dKey = `${d.minimumFractionDigits ?? ""}|${d.maximumFractionDigits ?? ""}`;
    if (col.type === "currency") {
      const locale = col.locale;
      const currency = col.currency ?? "EUR";
      return fmt(
        `currency|${locale}|${currency}|${dKey}`,
        () => new Intl.NumberFormat(locale, { style: "currency", currency, ...d }),
      ).format(value);
    }
    if (col.type === "percent") {
      return fmt(
        `percent|${col.locale ?? ""}|${dKey}`,
        () => new Intl.NumberFormat(col.locale, { style: "percent", ...d }),
      ).format(value);
    }
    if (d.minimumFractionDigits === undefined && d.maximumFractionDigits === undefined)
      return String(value);
    return fmt(
      `number|${col.locale ?? ""}|${dKey}`,
      () => new Intl.NumberFormat(col.locale, d),
    ).format(value);
  }
  if (col.type === "date" || col.type === "datetime" || col.type === "time") {
    if (typeof value === "boolean") return String(value);
    // A serial (a formula such as `=46027` or `=@datum*1`) shows as the date it is (§7.6).
    const text = typeof value === "number" ? serialText(value) : value;
    const date =
      col.type === "time" && /^\d{1,2}:\d{2}/.test(text)
        ? new Date(`1970-01-01T${text}`)
        : new Date(text);
    if (Number.isNaN(date.getTime())) return String(value);
    const dateStyle = col.type === "time" ? undefined : (col.dateStyle ?? "short");
    const timeStyle = col.type === "date" ? undefined : (col.timeStyle ?? "short");
    return fmt(
      `${col.type}|${col.locale ?? ""}|${dateStyle ?? ""}|${timeStyle ?? ""}`,
      () => new Intl.DateTimeFormat(col.locale, { dateStyle, timeStyle }),
    ).format(date);
  }
  if (col.type === "boolean") {
    if (value === true) return "true";
    if (value === false) return "false";
    return String(value);
  }
  return String(value);
}
