/** Parse an ISO (or Date-parseable) string; null when invalid. */
export function parseTimestamp(value: string): number | null {
  const ts = Date.parse(value);
  return Number.isNaN(ts) ? null : ts;
}

// One formatter per shape: building an Intl.DateTimeFormat costs far more than
// formatting with it, and list rows format a date each (#1714).
let timeFormat: Intl.DateTimeFormat | null = null;
let dayMonthFormat: Intl.DateTimeFormat | null = null;
let dayMonthYearFormat: Intl.DateTimeFormat | null = null;
let relativeDayFormat: Intl.RelativeTimeFormat | null = null;

function listTimeFormat(): Intl.DateTimeFormat {
  timeFormat ??= new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" });
  return timeFormat;
}

function listDayFormat(withYear: boolean): Intl.DateTimeFormat {
  if (withYear) {
    dayMonthYearFormat ??= new Intl.DateTimeFormat(undefined, {
      day: "2-digit",
      month: "short",
      year: "numeric",
    });
    return dayMonthYearFormat;
  }
  dayMonthFormat ??= new Intl.DateTimeFormat(undefined, { day: "2-digit", month: "short" });
  return dayMonthFormat;
}

function relativeFormat(): Intl.RelativeTimeFormat {
  relativeDayFormat ??= new Intl.RelativeTimeFormat(undefined, { numeric: "auto" });
  return relativeDayFormat;
}

function capitalise(label: string): string {
  return label.charAt(0).toLocaleUpperCase() + label.slice(1);
}

/** "Yesterday" in the viewer's language, capitalised for a list cell. */
function yesterdayLabel(): string {
  return capitalise(relativeFormat().format(-1, "day"));
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** Whole calendar days from `now` to `date` (local time; DST-safe). */
function calendarDaysBetween(now: Date, date: Date): number {
  const from = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  const to = Date.UTC(date.getFullYear(), date.getMonth(), date.getDate());
  return Math.round((to - from) / DAY_MS);
}

/**
 * A day relative to today, in the viewer's language and capitalised for a list
 * cell: "Today", "Tomorrow", "In 3 days", "Last week", "In 2 months", "3 years ago".
 * `{ capitalised: false }` keeps the case for use inside a phrase ("Due in 3 days").
 * Counts calendar days, so the time of day does not matter.
 */
export function formatRelativeDay(
  date: Date,
  now: Date = new Date(),
  { capitalised = true }: { capitalised?: boolean } = {},
): string {
  const text = relativeDayText(calendarDaysBetween(now, date));
  return capitalised ? capitalise(text) : text;
}

function relativeDayText(days: number): string {
  const size = Math.abs(days);
  const format = relativeFormat();
  if (size < 7) return format.format(days, "day");
  if (size < 30) return format.format(Math.trunc(days / 7), "week");
  if (size < 365) return format.format(Math.trunc(days / 30), "month");
  return format.format(Math.trunc(days / 365), "year");
}

function isSameDay(a: Date, b: Date): boolean {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

/**
 * Compact list/footer stamp, locale-based: time today, "Yesterday", day+month this
 * year, else day+month+year.
 */
export function formatListTimestamp(ms: number): string {
  const d = new Date(ms);
  const now = new Date();
  if (isSameDay(d, now)) return listTimeFormat().format(d);
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  if (isSameDay(d, yesterday)) return yesterdayLabel();
  return listDayFormat(d.getFullYear() !== now.getFullYear()).format(d);
}

/** The clock time of a list row ("14:20"), in the viewer's locale. */
export function formatListTime(ms: number): string {
  return listTimeFormat().format(new Date(ms));
}

/** The day of a list group: "Today", "Yesterday", day+month this year, else with the year. */
export function formatListDay(ms: number, now: Date = new Date()): string {
  const d = new Date(ms);
  if (isSameDay(d, now)) return capitalise(relativeFormat().format(0, "day"));
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  if (isSameDay(d, yesterday)) return yesterdayLabel();
  return listDayFormat(d.getFullYear() !== now.getFullYear()).format(d);
}

/**
 * {@link formatListTimestamp} for a date string. Returns the raw string when it is
 * not a parseable timestamp.
 */
export function formatListDateTime(raw: string): string {
  const ts = parseTimestamp(raw);
  if (ts === null) return raw;
  return formatListTimestamp(ts);
}
