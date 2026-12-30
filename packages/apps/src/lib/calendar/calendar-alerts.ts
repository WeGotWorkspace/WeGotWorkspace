import { Temporal } from "@/lib/datetime/temporal";
import type { JSCalendarAlert, JSCalendarEvent } from "@/lib/jmap-client";

/** JSCalendar `freeBusyStatus` (RFC 8984 §4.4.2). Default is busy. */
export type CalendarFreeBusyStatus = "busy" | "free";

export const DEFAULT_FREE_BUSY_STATUS: CalendarFreeBusyStatus = "busy";

/**
 * "Show as" for a new event (#1927, #1907 revision 2026-12-12): a Team calendar
 * starts Free (holidays, deadlines and notices must not block the whole Team; an
 * accepted invite makes the invitee's own copy Busy). In a personal calendar
 * all-day starts Free and timed starts Busy. Wire fallback stays busy.
 */
export function newEventFreeBusyStatus(
  allDay: boolean,
  teamCalendar = false,
): CalendarFreeBusyStatus {
  return allDay || teamCalendar ? "free" : DEFAULT_FREE_BUSY_STATUS;
}

/** JSCalendar `Alert.action` this UI persists. Leftover `"email"` / `"audio"` map to display. */
export type CalendarAlertAction = "display";

export const DEFAULT_ALERT_ACTION: CalendarAlertAction = "display";

export type CalendarAlertOffsetPreset = "at-start" | "5m" | "10m" | "15m" | "30m" | "1h" | "1d";

/** Offset dropdown value, including the empty trailing slot. */
export type CalendarAlertOffsetSelectValue = CalendarAlertOffsetPreset | "none";

export type CalendarEventAlertFormValue = {
  id: string;
  action: CalendarAlertAction;
  /** Signed ISO 8601 duration relative to start; null when the trigger is absolute. */
  offset: string | null;
  /** Absolute LocalDateTime / UTC when `offset` is null. */
  when?: string;
  /** Preserved when the wire used RELATED=END. */
  relatedTo?: "start" | "end";
};

export const ALERT_OFFSET_PRESETS: ReadonlyArray<{
  id: CalendarAlertOffsetPreset;
  offset: string;
}> = [
  { id: "at-start", offset: "PT0S" },
  { id: "5m", offset: "-PT5M" },
  { id: "10m", offset: "-PT10M" },
  { id: "15m", offset: "-PT15M" },
  { id: "30m", offset: "-PT30M" },
  { id: "1h", offset: "-PT1H" },
  { id: "1d", offset: "-P1D" },
];

const AT_START_OFFSETS = new Set(["PT0S", "-PT0S", "PT0M", "-PT0M", "P0D"]);

export function isFreeBusyStatus(value: unknown): value is CalendarFreeBusyStatus {
  return value === "busy" || value === "free";
}

/** RFC values only. Leftover `"tentative"` (and anything else) maps to busy. */
export function freeBusyStatusFromWire(value: unknown): CalendarFreeBusyStatus {
  return isFreeBusyStatus(value) ? value : DEFAULT_FREE_BUSY_STATUS;
}

/** This UI only persists display. Leftover `"email"` / `"audio"` (and anything else) map to display. */
export function alertActionFromWire(_value: unknown): CalendarAlertAction {
  return DEFAULT_ALERT_ACTION;
}

export function matchAlertOffsetPreset(offset: string): CalendarAlertOffsetPreset | null {
  if (AT_START_OFFSETS.has(offset)) return "at-start";
  return ALERT_OFFSET_PRESETS.find((preset) => preset.offset === offset)?.id ?? null;
}

export function isAlertOffsetSelectValue(value: string): value is CalendarAlertOffsetSelectValue {
  return value === "none" || ALERT_OFFSET_PRESETS.some((preset) => preset.id === value);
}

export function presetToOffset(preset: CalendarAlertOffsetPreset): string {
  const found = ALERT_OFFSET_PRESETS.find((entry) => entry.id === preset);
  return found?.offset ?? "PT0S";
}

export type AlertOffsetMinuteStyle = "minutes" | "mins";

function minuteUnit(count: number, style: AlertOffsetMinuteStyle): string {
  if (style === "mins") return count === 1 ? "min" : "mins";
  return count === 1 ? "minute" : "minutes";
}

/** Duration quantity only (`5 mins`, `1 day`) — no before/after. */
export function formatAlertOffsetQuantity(
  offset: string,
  minuteStyle: AlertOffsetMinuteStyle = "minutes",
): string | null {
  try {
    const duration = Temporal.Duration.from(offset.replace(/^-/, ""));
    if (
      duration.days > 0 &&
      duration.hours === 0 &&
      duration.minutes === 0 &&
      duration.seconds === 0
    ) {
      return `${duration.days} ${duration.days === 1 ? "day" : "days"}`;
    }
    if (
      duration.hours > 0 &&
      duration.days === 0 &&
      duration.minutes === 0 &&
      duration.seconds === 0
    ) {
      return `${duration.hours} ${duration.hours === 1 ? "hour" : "hours"}`;
    }
    const totalMinutes = Math.round(duration.total({ unit: "minutes" }));
    if (totalMinutes > 0 && duration.days === 0) {
      return `${totalMinutes} ${minuteUnit(totalMinutes, minuteStyle)}`;
    }
    return null;
  } catch {
    return null;
  }
}

/** Display-only label for a leftover offset that is not a prefab. */
export function formatUnmatchedAlertOffset(offset: string): string {
  const quantity = formatAlertOffsetQuantity(offset);
  if (!quantity) return offset;
  return offset.startsWith("-") ? `${quantity} before` : `${quantity} after`;
}

export function defaultEventAlert(
  existing: CalendarEventAlertFormValue[],
): CalendarEventAlertFormValue {
  return {
    id: nextAlertId(existing),
    action: "display",
    offset: "-PT15M",
  };
}

export function nextAlertId(existing: CalendarEventAlertFormValue[]): string {
  const used = new Set(existing.map((alert) => alert.id));
  let index = 1;
  while (used.has(`alert${index}`)) index += 1;
  return `alert${index}`;
}

/**
 * Persist only real alerts. Choosing None on a set row removes it; choosing an
 * offset on the empty trailing slot appends one. The UI always shows one extra
 * None row — it is not stored here.
 */
export function alertsAfterOffsetChange(args: {
  alerts: CalendarEventAlertFormValue[];
  rowId: string | null;
  value: CalendarAlertOffsetSelectValue;
  /** Tasks default to due/end; calendar omits this (event start). */
  defaultRelatedTo?: "start" | "end";
}): CalendarEventAlertFormValue[] {
  if (args.value === "none") {
    if (!args.rowId) return args.alerts;
    return args.alerts.filter((row) => row.id !== args.rowId);
  }
  const offset = presetToOffset(args.value);
  const relatedTo = args.defaultRelatedTo === "end" ? ("end" as const) : undefined;
  if (!args.rowId) {
    return [
      ...args.alerts,
      {
        id: nextAlertId(args.alerts),
        action: "display",
        offset,
        ...(relatedTo ? { relatedTo } : {}),
      },
    ];
  }
  return args.alerts.map((row) =>
    row.id === args.rowId
      ? {
          ...row,
          offset,
          when: undefined,
          ...(row.relatedTo || !relatedTo ? {} : { relatedTo }),
        }
      : row,
  );
}

function triggerRelatedTo(trigger: object): "start" | "end" {
  const relativeTo = "relativeTo" in trigger ? trigger.relativeTo : undefined;
  const relatedTo = "relatedTo" in trigger ? trigger.relatedTo : undefined;
  if (relativeTo === "end" || relatedTo === "end") return "end";
  return "start";
}

export function alertsFromWire(
  alerts: JSCalendarEvent["alerts"] | undefined | null,
): CalendarEventAlertFormValue[] {
  if (!alerts) return [];
  const rows: CalendarEventAlertFormValue[] = [];
  for (const [id, alert] of Object.entries(alerts)) {
    const row = alertFromWire(id, alert);
    if (row) rows.push(row);
  }
  return rows;
}

function alertFromWire(id: string, alert: JSCalendarAlert): CalendarEventAlertFormValue | null {
  const trigger = alert.trigger;
  if (!trigger || typeof trigger !== "object") return null;
  const action = alertActionFromWire(alert.action);
  if (typeof trigger.offset === "string" && trigger.offset.trim()) {
    const relatedTo = triggerRelatedTo(trigger);
    return {
      id,
      action,
      offset: trigger.offset,
      ...(relatedTo === "end" ? { relatedTo } : {}),
    };
  }
  if (typeof trigger.when === "string" && trigger.when.trim()) {
    return { id, action, offset: null, when: trigger.when };
  }
  return null;
}

export function alertsToWire(
  alerts: CalendarEventAlertFormValue[],
): Record<string, JSCalendarAlert> | null {
  if (alerts.length === 0) return null;
  const map: Record<string, JSCalendarAlert> = {};
  for (const row of alerts) {
    const alert = alertToWire(row);
    if (alert) map[row.id] = alert;
  }
  return Object.keys(map).length ? map : null;
}

function alertToWire(row: CalendarEventAlertFormValue): JSCalendarAlert | null {
  if (row.offset) {
    return {
      "@type": "Alert",
      action: DEFAULT_ALERT_ACTION,
      trigger: {
        "@type": "RelativeAlert",
        offset: row.offset,
        ...(row.relatedTo === "end" ? { relatedTo: "end" } : {}),
      },
    };
  }
  if (row.when) {
    return {
      "@type": "Alert",
      action: DEFAULT_ALERT_ACTION,
      trigger: {
        "@type": "AbsoluteAlert",
        when: row.when,
      },
    };
  }
  return null;
}

function normalizeAlert(alert: JSCalendarAlert): string {
  const trigger = alert.trigger;
  const action = alertActionFromWire(alert.action);
  if (trigger && typeof trigger === "object" && typeof trigger.offset === "string") {
    const related = triggerRelatedTo(trigger);
    return `offset:${action}:${trigger.offset}:${related}`;
  }
  if (trigger && typeof trigger === "object" && typeof trigger.when === "string") {
    return `absolute:${action}:${trigger.when}`;
  }
  return `opaque:${action}:${JSON.stringify(trigger)}`;
}

export function alertMapsEqual(
  left: Record<string, JSCalendarAlert> | null | undefined,
  right: Record<string, JSCalendarAlert> | null | undefined,
): boolean {
  const a = left && Object.keys(left).length ? left : null;
  const b = right && Object.keys(right).length ? right : null;
  if (a === b) return true;
  if (!a || !b) return false;
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  return keys.every((key) => {
    const other = b[key];
    return Boolean(other) && normalizeAlert(a[key]) === normalizeAlert(other);
  });
}
