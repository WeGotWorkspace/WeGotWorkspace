import type { Temporal } from "@/lib/datetime/temporal";

export type CalendarRecurrenceTermination =
  | { until: Temporal.PlainDateTime; count?: never }
  | { count: number; until?: never }
  | { until?: never; count?: never };
