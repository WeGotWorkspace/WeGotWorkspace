/**
 * Functions of the spec's set (ycsv-spec §8.1) that formulajs lacks or gets wrong, and the
 * glue that hands formulajs values the way Excel would. The rest is formulajs.
 */

type Scalar = number | string | boolean;

const flat = (value: unknown): unknown[] =>
  Array.isArray(value) ? value.flatMap((item) => flat(item)) : [value];

/** Excel equality for lookups: numbers by value, text case-insensitive. */
function same(a: unknown, b: unknown): boolean {
  if (typeof a === "string" && typeof b === "string") return a.toLowerCase() === b.toLowerCase();
  return a === b;
}

function before(a: unknown, b: unknown): boolean {
  if (typeof a === "number" && typeof b === "number") return a < b;
  return String(a).localeCompare(String(b), undefined, { sensitivity: "base" }) < 0;
}

/**
 * XMATCH's index (0-based) or -1. `matchMode` 0 exact, -1 exact or next smaller, 1 exact or
 * next larger; `searchMode` -1 searches from the end.
 */
function findIndex(key: unknown, keys: unknown[], matchMode: number, searchMode: number): number {
  const order = keys.map((_, i) => i);
  if (searchMode < 0) order.reverse();
  const exact = order.find((i) => same(keys[i], key));
  if (exact !== undefined || matchMode === 0) return exact ?? -1;
  let best = -1;
  for (const i of order) {
    const k = keys[i];
    if (k === "" || k === undefined) continue;
    const fits = matchMode < 0 ? before(k, key) : before(key, k);
    if (!fits) continue;
    const better = best < 0 || (matchMode < 0 ? before(keys[best], k) : before(k, keys[best]));
    if (better) best = i;
  }
  return best;
}

const num = (value: unknown, fallback: number): number =>
  value === undefined || value === "" ? fallback : Number(value);

/** XLOOKUP(key, lookIn, returnFrom, [ifNotFound], [matchMode], [searchMode]). */
function xlookup(args: unknown[]): Scalar | undefined {
  const keys = flat(args[1]);
  const out = flat(args[2]);
  if (keys.length === 0 || keys.length !== out.length) return undefined;
  const i = findIndex(args[0], keys, num(args[4], 0), num(args[5], 1));
  if (i < 0) return args.length > 3 ? (args[3] as Scalar) : undefined;
  return out[i] as Scalar;
}

/** XMATCH(key, lookIn, [matchMode], [searchMode]): the 1-based position. */
function xmatch(args: unknown[]): Scalar | undefined {
  const i = findIndex(args[0], flat(args[1]), num(args[2], 0), num(args[3], 1));
  return i < 0 ? undefined : i + 1;
}

/** HYPERLINK(url, [label]): the cell shows the label (§8.10). */
function hyperlink(args: unknown[]): Scalar {
  const label = args[1];
  return (label === undefined || label === "" ? args[0] : label) as Scalar;
}

// --- TEXT with a date or time format -----------------------------------------------------

const ISO = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?)?$/;
const TIME = /^(\d{2}):(\d{2})(?::(\d{2}))?$/;
const DAY_MS = 86_400_000;

type Parts = { y: number; mo: number; d: number; h: number; mi: number; s: number };

/** A date, time or datetime as ISO text (§7.6) or a serial number. */
function dateParts(value: unknown): Parts | null {
  if (typeof value === "number") {
    // Serial: days since 1899-12-30, the time of day as the fraction.
    const ms = Math.round((value - 25_569) * DAY_MS);
    const at = new Date(ms);
    return {
      y: at.getUTCFullYear(),
      mo: at.getUTCMonth() + 1,
      d: at.getUTCDate(),
      h: at.getUTCHours(),
      mi: at.getUTCMinutes(),
      s: at.getUTCSeconds(),
    };
  }
  if (typeof value !== "string") return null;
  const iso = ISO.exec(value);
  if (iso) {
    const [, y, mo, d, h = "0", mi = "0", s = "0"] = iso;
    return { y: +y!, mo: +mo!, d: +d!, h: +h, mi: +mi, s: +s };
  }
  const time = TIME.exec(value);
  if (time) {
    const [, h, mi, s = "0"] = time;
    return { y: 1899, mo: 12, d: 30, h: +h!, mi: +mi!, s: +s };
  }
  return null;
}

/** Whether a TEXT format writes a date or a time (number formats never use these codes). */
const isDateFormat = (format: string): boolean =>
  /[dyhs]|am\/pm/i.test(format.replace(/"[^"]*"|\\./g, ""));

const TOKEN = /"[^"]*"|\\.|yyyy|yy|mmmmm|mmmm|mmm|mm|m|dddd|ddd|dd|d|hh|h|ss|s|am\/pm|[^]/gi;

function formatDate(p: Parts, format: string, locale?: string): string {
  const date = new Date(Date.UTC(p.y, p.mo - 1, p.d));
  const name = (options: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat(locale, { ...options, timeZone: "UTC" }).format(date);
  const twelve = /am\/pm/i.test(format);
  const tokens = format.match(TOKEN) ?? [];
  const pad = (n: number) => String(n).padStart(2, "0");
  // `m` after an hour or before seconds is minutes, as in Excel.
  const isMinute = (i: number) => {
    const prev = tokens
      .slice(0, i)
      .reverse()
      .find((t) => /^[a-z]/i.test(t));
    const next = tokens.slice(i + 1).find((t) => /^[a-z]/i.test(t));
    return /^h/i.test(prev ?? "") || /^s/i.test(next ?? "");
  };
  const hour = twelve ? p.h % 12 || 12 : p.h;
  return tokens
    .map((t, i) => {
      const lower = t.toLowerCase();
      if (t.startsWith('"')) return t.slice(1, -1);
      if (t.startsWith("\\")) return t.slice(1);
      switch (lower) {
        case "yyyy":
          return String(p.y);
        case "yy":
          return pad(p.y % 100);
        case "mmmmm":
          return name({ month: "long" }).slice(0, 1);
        case "mmmm":
          return name({ month: "long" });
        case "mmm":
          return name({ month: "short" });
        case "mm":
          return isMinute(i) ? pad(p.mi) : pad(p.mo);
        case "m":
          return isMinute(i) ? String(p.mi) : String(p.mo);
        case "dddd":
          return name({ weekday: "long" });
        case "ddd":
          return name({ weekday: "short" });
        case "dd":
          return pad(p.d);
        case "d":
          return String(p.d);
        case "hh":
          return pad(hour);
        case "h":
          return String(hour);
        case "ss":
          return pad(p.s);
        case "s":
          return String(p.s);
        case "am/pm":
          return p.h < 12 ? "AM" : "PM";
        default:
          return t;
      }
    })
    .join("");
}

/** TEXT with a date or time format; undefined leaves a number format to formulajs. */
function text(args: unknown[]): Scalar | undefined {
  const format = args[1];
  if (typeof format !== "string" || !isDateFormat(format)) return undefined;
  const parts = dateParts(args[0]);
  return parts ? formatDate(parts, format) : undefined;
}

/** The suite's own functions: a value, or undefined for "not found / not applicable". */
export const OWN_FUNCTIONS: Record<string, (args: unknown[]) => Scalar | undefined> = {
  XLOOKUP: xlookup,
  XMATCH: xmatch,
  HYPERLINK: hyperlink,
};

/** TEXT for dates and times; other formats fall through to formulajs. */
export const ownText = text;

/** Functions whose criteria formulajs matches as text: TRUE never matched a boolean cell. */
const CRITERIA = new Set([
  "SUMIF",
  "SUMIFS",
  "COUNTIF",
  "COUNTIFS",
  "AVERAGEIF",
  "AVERAGEIFS",
  "MAXIFS",
  "MINIFS",
]);

const boolText = (value: unknown): unknown =>
  typeof value === "boolean"
    ? value
      ? "TRUE"
      : "FALSE"
    : Array.isArray(value)
      ? value.map(boolText)
      : value;

/** Arguments as formulajs needs them for `fn`. */
export function prepareArgs(fn: string, args: unknown[]): unknown[] {
  return CRITERIA.has(fn) ? args.map(boolText) : args;
}

/**
 * A `Date` formulajs returns as the ISO text date cells keep (§7.6), in local time: its
 * dates are local midnights, which `toISOString()` moved to the day before east of UTC.
 */
export function localIso(date: Date, withTime: boolean): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  const day = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  if (!withTime) return day;
  return `${day}T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}
