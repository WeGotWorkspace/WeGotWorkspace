/** Calendar code on the browser's built-in Temporal; see temporal-parity-calendar.test.shared.ts. */
import { expect, it } from "vitest";

import {
  CALENDAR_PARITY_SNAPSHOT,
  calendarParityResults,
  loadCalendarCode,
} from "./temporal-parity-calendar.test.shared";

it("expands recurrences and converts zones as stored, on the built-in Temporal", async () => {
  const native = (globalThis as { Temporal?: unknown }).Temporal;
  expect(native).toBeDefined();
  const code = await loadCalendarCode();
  expect(code.temporal.Temporal).toBe(native);

  const results = calendarParityResults(code);
  expect(results.split("\n").length).toBeGreaterThan(300);
  await expect(results).toMatchFileSnapshot(CALENDAR_PARITY_SNAPSHOT);
});
