/**
 * The date group a list row falls in, newest first: "Today", "Yesterday", "Last week" (the
 * five days before that), then a month for the twelve months back ("December"; a month of an
 * earlier year carries its year), then a year ("2024"). Labels are in the viewer's language.
 * Used for sticky headers over lists sorted by date (Mail).
 */
export type ListDateGroup = { key: string; label: string };

let relative: Intl.RelativeTimeFormat | null = null;
let month: Intl.DateTimeFormat | null = null;
let monthYear: Intl.DateTimeFormat | null = null;

const capitalise = (label: string) => label.charAt(0).toLocaleUpperCase() + label.slice(1);
const relativeFormat = () =>
  (relative ??= new Intl.RelativeTimeFormat(undefined, { numeric: "auto" }));

const DAY_MS = 24 * 60 * 60 * 1000;

function calendarDaysAgo(now: Date, date: Date): number {
  const from = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  const to = Date.UTC(date.getFullYear(), date.getMonth(), date.getDate());
  return Math.round((from - to) / DAY_MS);
}

export function listDateGroup(ms: number, now: Date = new Date()): ListDateGroup {
  const date = new Date(ms);
  const days = calendarDaysAgo(now, date);
  // A date ahead (a clock off, a scheduled send) reads as today.
  if (days <= 0) return { key: "today", label: capitalise(relativeFormat().format(0, "day")) };
  if (days === 1)
    return { key: "yesterday", label: capitalise(relativeFormat().format(-1, "day")) };
  if (days < 7) return { key: "last-week", label: capitalise(relativeFormat().format(-1, "week")) };
  const monthsAgo =
    (now.getFullYear() - date.getFullYear()) * 12 + (now.getMonth() - date.getMonth());
  if (monthsAgo < 12) {
    const sameYear = date.getFullYear() === now.getFullYear();
    const format = sameYear
      ? (month ??= new Intl.DateTimeFormat(undefined, { month: "long" }))
      : (monthYear ??= new Intl.DateTimeFormat(undefined, { month: "long", year: "numeric" }));
    return {
      key: `month-${date.getFullYear()}-${date.getMonth() + 1}`,
      label: capitalise(format.format(date)),
    };
  }
  return { key: `year-${date.getFullYear()}`, label: String(date.getFullYear()) };
}
