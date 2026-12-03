export type MailSnoozeId = "later-today" | "tomorrow" | "weekend" | "next-week";

export type MailSnoozePreset = { id: MailSnoozeId; date: Date };

function at(base: Date, dayOffset: number, hour: number): Date {
  const date = new Date(base);
  date.setDate(date.getDate() + dayOffset);
  date.setHours(hour, 0, 0, 0);
  return date;
}

/**
 * The quick choices of the Snooze menu, in the viewer's local time. "Later
 * today" (18:00) is left out from 15:00 on, when it would be too close to be
 * useful. The weekend is the coming Saturday and next week the coming Monday.
 */
export function mailSnoozePresets(now: Date): MailSnoozePreset[] {
  const presets: MailSnoozePreset[] = [];
  if (now.getHours() < 15) presets.push({ id: "later-today", date: at(now, 0, 18) });
  presets.push({ id: "tomorrow", date: at(now, 1, 8) });
  const day = now.getDay();
  const toSaturday = (6 - day + 7) % 7 || 7;
  presets.push({ id: "weekend", date: at(now, toSaturday, 8) });
  const toMonday = (1 - day + 7) % 7 || 7;
  presets.push({ id: "next-week", date: at(now, toMonday, 8) });
  return presets;
}
