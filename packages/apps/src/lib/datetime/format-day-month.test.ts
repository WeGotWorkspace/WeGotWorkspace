import { describe, expect, it } from "vitest";
import { formatDayMonth } from "@/lib/datetime/format-day-month";

describe("formatDayMonth", () => {
  const now = Date.parse("2026-12-23T12:00:00Z");

  it("leaves out the year when it is this year and adds it otherwise", () => {
    expect(formatDayMonth("2026-12-30T10:00:00Z", now)).not.toMatch(/2026/);
    expect(formatDayMonth("2027-01-06T10:00:00Z", now)).toMatch(/2027/);
  });

  it("is null for a missing or unreadable date", () => {
    expect(formatDayMonth(null, now)).toBeNull();
    expect(formatDayMonth("soon", now)).toBeNull();
  });
});
