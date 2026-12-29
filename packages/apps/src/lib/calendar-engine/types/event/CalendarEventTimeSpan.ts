import type { Temporal } from "@/lib/datetime/temporal";

export type CalendarEventTimeSpan =
  | {
      end: Temporal.PlainDateTime;
      duration?: never;
    }
  | {
      duration: Temporal.Duration;
      end?: never;
    };
