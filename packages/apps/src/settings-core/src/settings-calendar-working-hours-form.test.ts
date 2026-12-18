import { describe, expect, it } from "vitest";
import {
  calendarWorkingHoursToForm,
  calendarWorkingHoursUpdateFromForm,
  withWorkingTime,
  workingTimeFieldValue,
} from "@/settings-core/src/settings-calendar-working-hours-form";
import { mockCalendarWorkingHours } from "@/lib/api/mock/calendar-working-hours";

describe("working hours form", () => {
  it("lists all seven days, with the stored ones on", () => {
    const form = calendarWorkingHoursToForm(
      mockCalendarWorkingHours({
        enabled: true,
        timeZone: "Europe/Amsterdam",
        days: [{ day: 2, start: "08:30", end: "24:00" }],
      }),
    );
    expect(form.timeZone).toBe("Europe/Amsterdam");
    expect(form.days).toHaveLength(7);
    expect(form.days[1]).toEqual({ day: 2, on: true, start: "08:30", end: "24:00" });
    expect(form.days[0]).toEqual({ day: 1, on: false, start: "09:00", end: "17:00" });
  });

  it("falls back to a timezone when none is stored", () => {
    expect(calendarWorkingHoursToForm(mockCalendarWorkingHours()).timeZone).not.toBe("");
  });

  it("sends only the days that are on", () => {
    const loaded = mockCalendarWorkingHours();
    const form = calendarWorkingHoursToForm(loaded);
    form.enabled = true;
    form.timeZone = "UTC";
    form.days[0] = { ...form.days[0]!, on: false };
    expect(calendarWorkingHoursUpdateFromForm(loaded, form)).toEqual({
      enabled: true,
      timeZone: "UTC",
      days: [2, 3, 4, 5].map((day) => ({ day, start: "09:00", end: "17:00" })),
    });
  });

  it("keeps the end after the start", () => {
    const day = { day: 1, on: true, start: "09:00", end: "17:00" };
    expect(withWorkingTime(day, "start", "17:30")).toEqual({
      ...day,
      start: "17:30",
      end: "18:30",
    });
    expect(withWorkingTime(day, "start", "23:30")).toEqual({
      ...day,
      start: "23:30",
      end: "24:00",
    });
    expect(withWorkingTime(day, "end", "08:00")).toEqual({ ...day, start: "07:00", end: "08:00" });
    expect(withWorkingTime(day, "end", "00:30")).toEqual({ ...day, start: "00:00", end: "00:30" });
    expect(withWorkingTime(day, "end", "00:00")).toEqual({ ...day, end: "24:00" });
    expect(workingTimeFieldValue("24:00")).toBe("00:00");
  });
});
