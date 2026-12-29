import { describe, expect, it } from "vitest";
import { Temporal } from "@/lib/datetime/temporal";
import type { CalendarInfo } from "@/lib/models/calendar-types";
import {
  createIntentToForm,
  emptyCalendarEventForm,
  formToDraft,
  patchCalendarEventForm,
} from "@/calendar-core/src/calendar-editor-model";

/** #1907 revision 2026-12-12: a new event in a Team calendar starts "Show as: Free". */

const calendars: CalendarInfo[] = [
  { id: "default", name: "Personal", color: "#3b82f6", scope: "personal" },
  { id: "group-studio", name: "Studio", color: "#22c55e", scope: "group", groupSlug: "studio" },
];

function timedIntent() {
  return {
    start: Temporal.PlainDateTime.from("2033-01-12T14:00:00"),
    end: Temporal.PlainDateTime.from("2033-01-12T15:00:00"),
    allDay: false,
  };
}

describe("new event Show as default per calendar", () => {
  it("starts a timed event in a Team calendar as Free and writes it on create", () => {
    const fromMenu = emptyCalendarEventForm("group-studio", "2033-01-12", "14:00", null, calendars);
    const fromDrag = createIntentToForm("group-studio", timedIntent(), null, calendars);
    expect(fromMenu.freeBusyStatus).toBe("free");
    expect(fromDrag.freeBusyStatus).toBe("free");
    expect(formToDraft({ ...fromDrag, title: "Office closed" }).freeBusyStatus).toBe("free");
  });

  it("keeps today's personal default: timed Busy", () => {
    const form = createIntentToForm("default", timedIntent(), null, calendars);
    expect(form.freeBusyStatus).toBe("busy");
  });

  it("stays Free in a Team calendar when all-day is toggled both ways", () => {
    const team = createIntentToForm("group-studio", timedIntent(), null, calendars);
    const allDay = patchCalendarEventForm(team, { allDay: true }, { calendars });
    expect(allDay.freeBusyStatus).toBe("free");
    expect(patchCalendarEventForm(allDay, { allDay: false }, { calendars }).freeBusyStatus).toBe(
      "free",
    );
  });

  it("moves the default along when the target calendar is switched", () => {
    const personal = createIntentToForm("default", timedIntent(), null, calendars);
    const toTeam = patchCalendarEventForm(personal, { calendarId: "group-studio" }, { calendars });
    expect(toTeam.freeBusyStatus).toBe("free");
    const back = patchCalendarEventForm(toTeam, { calendarId: "default" }, { calendars });
    expect(back.freeBusyStatus).toBe("busy");
  });

  it("keeps the author's choice once they touched Show as", () => {
    const team = createIntentToForm("group-studio", timedIntent(), null, calendars);
    const chosenBusy = patchCalendarEventForm(team, { freeBusyStatus: "busy" }, { calendars });
    expect(chosenBusy.freeBusyStatus).toBe("busy");
    const moved = patchCalendarEventForm(chosenBusy, { calendarId: "default" }, { calendars });
    expect(
      patchCalendarEventForm(moved, { calendarId: "group-studio" }, { calendars }),
    ).toMatchObject({ freeBusyStatus: "busy" });

    const personal = createIntentToForm("default", timedIntent(), null, calendars);
    const chosenFree = patchCalendarEventForm(personal, { freeBusyStatus: "free" }, { calendars });
    expect(
      patchCalendarEventForm(chosenFree, { calendarId: "group-studio" }, { calendars })
        .freeBusyStatus,
    ).toBe("free");
    expect(
      patchCalendarEventForm(
        patchCalendarEventForm(chosenFree, { calendarId: "group-studio" }, { calendars }),
        { calendarId: "default" },
        { calendars },
      ).freeBusyStatus,
    ).toBe("free");
  });

  it("counts an unknown calendar as personal", () => {
    expect(createIntentToForm("gone", timedIntent()).freeBusyStatus).toBe("busy");
  });
});
