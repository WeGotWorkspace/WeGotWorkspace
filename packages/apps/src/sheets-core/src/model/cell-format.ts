import type { CellValue } from "./mock-formula";
import type { SheetColumn } from "./workbook-types";

/**
 * Display text for a value in a typed column (spec §6). Formatting never changes the
 * stored value; percent is a fraction shown with `%`. A value the type cannot parse is
 * shown as typed (the engine will flag it).
 */
export function formatCellValue(
  value: CellValue,
  column: SheetColumn | undefined,
  locale?: string,
): string {
  if (value === null) return "";
  if (typeof value === "string" && value.startsWith("#")) return value;
  const type = column?.type ?? "string";
  const format = column?.format ?? {};
  const loc = format.locale ?? locale;
  const digits = {
    minimumFractionDigits: format.minimumFractionDigits,
    maximumFractionDigits: format.maximumFractionDigits,
  };
  try {
    switch (type) {
      case "number":
      case "currency":
      case "percent": {
        const number = typeof value === "number" ? value : Number(value);
        if (typeof value === "boolean" || Number.isNaN(number)) return String(value);
        return new Intl.NumberFormat(loc, {
          style: type === "number" ? "decimal" : type,
          currency: type === "currency" ? (format.currency ?? "EUR") : undefined,
          ...clampDigits(digits),
        }).format(number);
      }
      case "date":
      case "datetime":
      case "time": {
        const date = parseTemporal(String(value), type);
        if (!date) return String(value);
        return new Intl.DateTimeFormat(loc, {
          dateStyle: type === "time" ? undefined : (format.dateStyle ?? "medium"),
          timeStyle: type === "date" ? undefined : (format.timeStyle ?? "short"),
        }).format(date);
      }
      case "boolean":
        return typeof value === "boolean" ? (value ? "TRUE" : "FALSE") : String(value);
      default:
        return typeof value === "number"
          ? new Intl.NumberFormat(loc, { maximumFractionDigits: 10 }).format(value)
          : String(value);
    }
  } catch {
    return String(value);
  }
}

function clampDigits(digits: { minimumFractionDigits?: number; maximumFractionDigits?: number }) {
  const min = digits.minimumFractionDigits;
  const max = digits.maximumFractionDigits;
  if (min === undefined && max === undefined) return {};
  const lo = Math.max(0, Math.min(20, min ?? 0));
  return {
    minimumFractionDigits: lo,
    maximumFractionDigits: Math.max(lo, Math.min(20, max ?? lo)),
  };
}

function parseTemporal(text: string, type: "date" | "datetime" | "time"): Date | null {
  const source =
    type === "time" ? `1970-01-01T${text}` : type === "date" ? `${text}T00:00:00` : text;
  const date = new Date(source);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** Right-align numbers by default, like every spreadsheet. */
export function defaultAlign(
  value: CellValue,
  column: SheetColumn | undefined,
): "left" | "right" | "center" {
  if (column?.type === "boolean" || typeof value === "boolean") return "center";
  if (typeof value === "number") return "right";
  if (column && ["number", "currency", "percent", "date", "time", "datetime"].includes(column.type))
    return "right";
  return "left";
}

/** Fraction digits a number column shows now; the default when the column sets none. */
export function shownFractionDigits(column: SheetColumn): number {
  if (column.format.maximumFractionDigits !== undefined) return column.format.maximumFractionDigits;
  if (column.type === "currency") return 2;
  if (column.type === "percent") return 0;
  return 2;
}
