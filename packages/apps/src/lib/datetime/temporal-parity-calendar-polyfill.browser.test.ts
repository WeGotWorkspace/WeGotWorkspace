/**
 * Calendar code on the polyfill (Safari's path), in a browser that has a built-in Temporal:
 * hide it before the modules load. See temporal-parity-calendar.test.shared.ts.
 */
import { afterAll, expect, it, vi } from "vitest";

import {
  CALENDAR_PARITY_SNAPSHOT,
  calendarParityResults,
  loadCalendarCode,
} from "./temporal-parity-calendar.test.shared";

afterAll(() => {
  vi.unstubAllGlobals();
});

it("expands recurrences and converts zones as stored, on the polyfill", async () => {
  expect((globalThis as { Temporal?: unknown }).Temporal).toBeDefined();
  vi.stubGlobal("Temporal", undefined);
  const code = await loadCalendarCode();
  expect(code.temporal.Temporal).toBe(code.temporal.PolyfillTemporal);

  await expect(calendarParityResults(code)).toMatchFileSnapshot(CALENDAR_PARITY_SNAPSHOT);
});
