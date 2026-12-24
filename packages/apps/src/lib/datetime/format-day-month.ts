/**
 * "29 December" in the reader's locale, with the year when it is not this year; null for a
 * missing or unreadable ISO date. Used for policy deadlines (#3049).
 */
export function formatDayMonth(iso: string | null, now = Date.now()): string | null {
  if (!iso) return null;
  const at = Date.parse(iso);
  if (Number.isNaN(at)) return null;
  return new Intl.DateTimeFormat(undefined, {
    day: "numeric",
    month: "long",
    ...(new Date(at).getFullYear() !== new Date(now).getFullYear() ? { year: "numeric" } : {}),
  }).format(at);
}
