import type {
  CalendarRecurrenceNDay,
  CalendarRecurrenceRule,
} from "@wgw/openapi-types/calendars-types";
import type { Task } from "@/lib/models/tasks-types";

/**
 * Task recurrence in the RFC 8984 form, the same as calendar events (#3145):
 * byDay as NDay objects, byMonth as strings. The API speaks only this form
 * (#3146), but a task this device cached before #3145, or a write it queued
 * then, can still hold the old form (iCalendar byDay strings such as "MO" or
 * "-1FR", byMonth numbers); this turns local data into the new one.
 */

/** The old form's copy the server sent until #3146; a cached row may still carry it. Never kept. */
const LEGACY_RULES_KEY = "recurrenceRulesLegacy";

const NDAY_FROM_ICS = /^([+-]?\d{1,2})?(MO|TU|WE|TH|FR|SA|SU)$/i;

function nDayFromIcs(value: string): CalendarRecurrenceNDay | null {
  const match = NDAY_FROM_ICS.exec(value.trim());
  if (!match) return null;
  const nDay: CalendarRecurrenceNDay = {
    "@type": "NDay",
    day: match[2]!.toLowerCase() as CalendarRecurrenceNDay["day"],
  };
  if (match[1] !== undefined) nDay.nthOfPeriod = Number(match[1]);
  return nDay;
}

/** One rule in the RFC 8984 form; a rule already in that form comes back equal. */
export function taskRecurrenceRuleToRfc8984(rule: object): CalendarRecurrenceRule {
  const next = { ...rule } as Record<string, unknown>;
  if (Array.isArray(next.byDay)) {
    next.byDay = next.byDay.map((day: unknown) =>
      typeof day === "string" ? (nDayFromIcs(day) ?? day) : day,
    );
  }
  if (Array.isArray(next.byMonth)) {
    next.byMonth = next.byMonth.map((month: unknown) =>
      typeof month === "number" ? String(month) : month,
    );
  }
  return next as CalendarRecurrenceRule;
}

/**
 * The task with its rules in the RFC 8984 form and without the legacy copy.
 * A task with neither comes back as the same object.
 */
export function taskWithRfc8984Recurrence(task: Task): Task {
  const rules = task.recurrenceRules as readonly object[] | undefined;
  if (!Array.isArray(rules) && !(LEGACY_RULES_KEY in task)) return task;
  const { [LEGACY_RULES_KEY]: _legacy, ...rest } = task as Task & { [LEGACY_RULES_KEY]?: unknown };
  return Array.isArray(rules)
    ? { ...rest, recurrenceRules: rules.map(taskRecurrenceRuleToRfc8984) }
    : rest;
}
