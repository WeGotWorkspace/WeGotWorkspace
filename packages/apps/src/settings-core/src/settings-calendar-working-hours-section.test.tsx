import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createMockCalendarWorkingHoursOperations,
  mockCalendarWorkingHours,
} from "@/lib/api/mock/calendar-working-hours";
import type { CalendarWorkingHoursOperations } from "@/lib/api/wgw/calendar-working-hours";
import { writeCalendarDisplayPrefs } from "@/lib/calendar-display-prefs";
import { notifySettingsSliceSaved } from "@/lib/settings-slice-saved";
import { calendarWorkingHoursLabels as labels } from "@/settings-core/src/settings-calendar-working-hours-labels";
import { SettingsCalendarWorkingHoursSection } from "@/settings-core/src/settings-calendar-working-hours-section";
import { TooltipProvider } from "@/ui/tooltip";
import type { CalendarWorkingHours } from "@wgw/openapi-types/calendars-types";

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));

vi.mock("@/hooks/use-app-toast", () => ({
  useAppToast: () => ({ showSuccess: toast.success, showError: toast.error }),
}));

function setOnline(online: boolean): void {
  Object.defineProperty(window.navigator, "onLine", { configurable: true, get: () => online });
  window.dispatchEvent(new Event(online ? "online" : "offline"));
}

function renderSection(operations: CalendarWorkingHoursOperations) {
  return render(
    <TooltipProvider>
      <SettingsCalendarWorkingHoursSection operations={operations} />
    </TooltipProvider>,
  );
}

function spied(seed: CalendarWorkingHours = mockCalendarWorkingHours()) {
  const operations = createMockCalendarWorkingHoursOperations(seed);
  vi.spyOn(operations, "save");
  return operations;
}

/** Types a time and leaves the field, as a person would. */
function setTime(name: string, value: string): void {
  const input = screen.getByLabelText(name);
  fireEvent.change(input, { target: { value } });
  fireEvent.blur(input);
}

beforeEach(() => {
  setOnline(true);
  toast.error.mockClear();
  window.localStorage.clear();
  writeCalendarDisplayPrefs({ timeZone: "Europe/Amsterdam", weekStart: 1 });
});

afterEach(() => {
  cleanup();
  setOnline(true);
});

describe("SettingsCalendarWorkingHoursSection", () => {
  it("orders the days by Week starts on, also when it changes on the page", async () => {
    renderSection(spied(mockCalendarWorkingHours({ enabled: true })));
    const firstDay = () =>
      screen
        .getAllByRole("switch")
        .find((node) => node.getAttribute("aria-label")?.startsWith("Work on"))
        ?.getAttribute("aria-label");
    await screen.findByRole("switch", { name: labels.dayToggle("Monday") });
    expect(firstDay()).toBe(labels.dayToggle("Monday"));

    writeCalendarDisplayPrefs({ timeZone: "Europe/Amsterdam", weekStart: 7 });
    act(() => notifySettingsSliceSaved({ panelId: "calendar", sliceId: "calendar-display" }));
    expect(firstDay()).toBe(labels.dayToggle("Sunday"));
  });

  it("starts off with only the switch", async () => {
    renderSection(spied());
    const toggle = await screen.findByRole("switch", { name: labels.switch });
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    expect(screen.queryByRole("combobox", { name: labels.timeZoneName })).toBeNull();
    expect(screen.queryByLabelText(labels.start("Monday"))).toBeNull();
  });

  it("turning it on saves the default week in the calendar's timezone", async () => {
    const operations = spied();
    renderSection(operations);
    fireEvent.click(await screen.findByRole("switch", { name: labels.switch }));

    await waitFor(() => expect(operations.save).toHaveBeenCalledTimes(1));
    expect(operations.save).toHaveBeenCalledWith({
      enabled: true,
      timeZone: "Europe/Amsterdam",
      days: [1, 2, 3, 4, 5].map((day) => ({ day, start: "09:00", end: "17:00" })),
    });
    const saturday = screen.getByRole("switch", { name: labels.dayToggle("Saturday") });
    expect(saturday.getAttribute("aria-checked")).toBe("false");
    expect(screen.getAllByText(labels.dayOff)).toHaveLength(2);
  });

  it("saves a changed time, keeps the end after the start, and a day off", async () => {
    const operations = spied(mockCalendarWorkingHours({ enabled: true, timeZone: "UTC" }));
    renderSection(operations);
    await screen.findByLabelText(labels.start("Monday"));

    setTime(labels.start("Monday"), "17:30");
    fireEvent.click(screen.getByRole("switch", { name: labels.dayToggle("Friday") }));

    await waitFor(() => expect(operations.save).toHaveBeenCalled());
    const last = vi.mocked(operations.save).mock.calls.at(-1)![0];
    expect(last.days).toEqual([
      { day: 1, start: "17:30", end: "18:30" },
      ...[2, 3, 4].map((day) => ({ day, start: "09:00", end: "17:00" })),
    ]);
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("says it needs a connection offline", async () => {
    setOnline(false);
    renderSection(spied());
    expect(await screen.findByText(labels.offline)).toBeTruthy();
  });
});
