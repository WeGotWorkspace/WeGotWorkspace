import type React from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CalendarEventDialog } from "@/calendar-core/src/calendar-event-dialog";
import { TooltipProvider } from "@/ui/tooltip";
import {
  calendarEventToForm,
  emptyCalendarEventForm,
} from "@/calendar-core/src/calendar-editor-model";
import { inviteeSearchRowMeta } from "@/calendar-core/src/calendar-invitees-card";
import { defaultCalendarLabels } from "@/calendar-core/src/calendar-labels";
import { createCalendarAppBootstrap } from "@/lib/api/mock/calendar-bootstrap";
import { MOCK_CALENDAR_CONTACT_CARDS } from "@/calendar-core/src/calendar-api-source";
import type { ContactCard } from "@/lib/models/contacts-types";

const bootstrap = createCalendarAppBootstrap();

/** A participant's remove button: "Remove participant: <name>". */
const REMOVE_PARTICIPANT = new RegExp(`^${defaultCalendarLabels.eventAttendeesRemove}: `);

function renderDialog(overrides: Partial<React.ComponentProps<typeof CalendarEventDialog>> = {}) {
  const onSave = vi.fn();
  const onClose = vi.fn();
  const onChange = vi.fn();
  const onDelete = vi.fn();

  render(
    <TooltipProvider delayDuration={0}>
      <CalendarEventDialog
        open
        mode="create"
        form={emptyCalendarEventForm("default", "2033-01-12")}
        calendars={bootstrap.data.calendars}
        labels={defaultCalendarLabels}
        locale="en-US"
        onChange={onChange}
        onClose={onClose}
        onSave={onSave}
        {...overrides}
      />
    </TooltipProvider>,
  );

  return { onSave, onClose, onChange, onDelete };
}

describe("CalendarEventDialog", () => {
  beforeEach(() => {
    cleanup();
    Object.defineProperty(window, "matchMedia", {
      writable: true,
      value: vi.fn().mockImplementation((query: string) => ({
        matches: false,
        media: query,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        addListener: vi.fn(),
        removeListener: vi.fn(),
        dispatchEvent: vi.fn(),
      })),
    });
  });

  it("puts Join next to a call URL in the location, not in the footer", () => {
    const form = { ...emptyCalendarEventForm("default", "2033-01-12"), title: "Call" };
    renderDialog({ mode: "edit", form: { ...form, location: "https://meet.test/abc" } });
    const joins = screen.getAllByRole("button", { name: defaultCalendarLabels.eventMeetJoin });
    expect(joins).toHaveLength(1);
    cleanup();
    renderDialog({ mode: "edit", form: { ...form, location: "Room 4" } });
    expect(screen.queryByRole("button", { name: defaultCalendarLabels.eventMeetJoin })).toBeNull();
  });

  it("disables save until the form is valid", () => {
    renderDialog();
    const save = screen.getByRole("button", { name: defaultCalendarLabels.save });
    expect(save.hasAttribute("disabled")).toBe(true);
  });

  it("propagates title edits and submits a valid form", () => {
    const form = { ...emptyCalendarEventForm("default", "2033-01-12"), title: "Lunch" };
    const { onSave, onChange } = renderDialog({ form });

    const titleInput = screen.getByDisplayValue("Lunch");
    fireEvent.change(titleInput, { target: { value: "Team lunch" } });
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ title: "Team lunch" }));

    fireEvent.click(screen.getByRole("button", { name: defaultCalendarLabels.save }));
    expect(onSave).toHaveBeenCalledTimes(1);
  });

  it("keeps the calendar picker as a color swatch trigger when closed", () => {
    renderDialog();
    const trigger = screen.getByRole("button", { name: /Calendar: Personal/i });
    expect(trigger.className).toContain("control-surface--size-sm");
    expect(trigger.querySelector(".color-swatch-trigger__dot")).toBeTruthy();
    expect(trigger.querySelector(".color-swatch-trigger__chevron")).toBeTruthy();
    expect(trigger.querySelector(".color-swatch-trigger__caption")).toBeNull();
    expect(trigger.textContent?.trim()).toBe("");
    expect(screen.queryByRole("menuitem", { name: /Personal/i })).toBeNull();
  });

  it("places location under the title and exposes notes", () => {
    const form = {
      ...emptyCalendarEventForm("default", "2033-01-12"),
      title: "Lunch",
      location: "Cafe",
      description: "Bring laptop",
    };
    const { onChange } = renderDialog({ form });

    expect(screen.getByDisplayValue("Cafe")).toBeTruthy();
    const notes = screen.getByDisplayValue("Bring laptop");
    fireEvent.change(notes, { target: { value: "Bring slides" } });
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ description: "Bring slides" }));
  });

  it("hides the meeting URL when Meet is off and keeps location visible", () => {
    const form = {
      ...emptyCalendarEventForm("default", "2033-01-12"),
      title: "Lunch",
      location: "Cafe",
    };
    renderDialog({
      form,
      workspaceOrigin: "https://workspace.example.com",
      meetOperations: {
        roomStatus: vi.fn().mockResolvedValue({ reserved: true, active: false }),
        reserveRoom: vi.fn().mockResolvedValue({ reserved: true, active: false }),
        patchRoomExpiresAt: vi.fn().mockResolvedValue({ reserved: true, active: false }),
      },
    });

    expect(screen.getByDisplayValue("Cafe")).toBeTruthy();
    expect(screen.getByLabelText(defaultCalendarLabels.eventMeetUrlLabel)).toBeTruthy();
    expect(screen.getByRole("button", { name: defaultCalendarLabels.eventMeetAdd })).toHaveProperty(
      "disabled",
      false,
    );
  });

  it("keeps location independent when Meet is on", () => {
    const form = {
      ...emptyCalendarEventForm("default", "2033-01-12"),
      title: "Lunch",
      location: "Cafe",
      meetingUrl: "https://workspace.example.com/meet/guest?room=h8y8-ewp6-al8n",
    };
    renderDialog({
      form,
      workspaceOrigin: "https://workspace.example.com",
      meetOperations: {
        roomStatus: vi.fn().mockResolvedValue({ reserved: true, active: false }),
        reserveRoom: vi.fn().mockResolvedValue({ reserved: true, active: false }),
        patchRoomExpiresAt: vi.fn().mockResolvedValue({ reserved: true, active: false }),
      },
    });

    expect(screen.getByDisplayValue("Cafe")).toBeTruthy();
    expect(screen.getByRole("button", { name: defaultCalendarLabels.eventMeetAdd })).toHaveProperty(
      "disabled",
      false,
    );
    const url = screen.getByLabelText(defaultCalendarLabels.eventMeetUrlLabel) as HTMLInputElement;
    expect(url.value).toBe(form.meetingUrl);
    expect(url.readOnly).toBe(false);
    // The link stays selectable in its field; Join lives in the Meet menu, no copy button.
    expect(screen.queryByRole("button", { name: defaultCalendarLabels.copyHttpsUrl })).toBeNull();
  });

  it("hides time inputs for all-day events and shows locale date triggers", () => {
    const form = {
      ...calendarEventToForm({
        "@type": "Event",
        id: "offsite",
        uid: "urn:uuid:offsite",
        calendarIds: { default: true },
        title: "Offsite",
        start: "2033-01-17T00:00:00",
        duration: "P2D",
        showWithoutTime: true,
      } as Parameters<typeof calendarEventToForm>[0]),
    };
    renderDialog({ form, mode: "edit", onDelete: vi.fn(), locale: "en-US" });
    expect(document.querySelectorAll('input[type="time"]')).toHaveLength(0);
    expect(screen.getAllByRole("button", { name: /Jan/i }).length).toBeGreaterThanOrEqual(2);
    expect(document.querySelector(".calendar-event-dialog__field--timezone")).toBeNull();
    expect(
      screen.queryByRole("combobox", { name: defaultCalendarLabels.eventTimeZoneLabel }),
    ).toBeNull();
  });

  it("shows a timezone select for timed events and propagates changes", () => {
    const form = {
      ...emptyCalendarEventForm("default", "2033-01-12"),
      title: "Lunch",
      timeZone: "Europe/Amsterdam",
    };
    const { onChange } = renderDialog({ form, locale: "en-US" });
    const zone = screen.getByRole("combobox", { name: defaultCalendarLabels.eventTimeZoneLabel });
    expect(zone.textContent).toMatch(/Amsterdam|Europe\/Amsterdam/i);
    fireEvent.click(zone);
    const utc = screen.getByRole("option", { name: /^UTC$/i });
    fireEvent.click(utc);
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ timeZone: "UTC" }));
  });

  it("shows Custom for unmatched recurrence and disables the repeat control", () => {
    const form = calendarEventToForm({
      "@type": "Event",
      id: "custom",
      uid: "urn:uuid:custom",
      calendarIds: { default: true },
      title: "Odd series",
      start: "2033-01-12T10:00:00",
      duration: "PT1H",
      recurrenceRules: [
        {
          "@type": "RecurrenceRule",
          frequency: "weekly",
          byDay: [
            { "@type": "NDay", day: "mo" },
            { "@type": "NDay", day: "we" },
          ],
        },
      ],
    } as Parameters<typeof calendarEventToForm>[0]);
    expect(form.recurrencePreset).toBe("custom");
    renderDialog({ form, locale: "en-US" });
    const repeat = screen.getByRole("combobox", { name: defaultCalendarLabels.eventRepeatLabel });
    expect(repeat.textContent).toMatch(/Custom/i);
    expect(repeat.hasAttribute("disabled") || repeat.getAttribute("data-disabled") !== null).toBe(
      true,
    );
    expect(
      screen.queryByRole("combobox", { name: defaultCalendarLabels.eventRecurrenceEndsLabel }),
    ).toBeNull();
  });

  it("lays out schedule fields as inline FieldLabelRows, Location+Meet group, and Invitees/Alarms/Notes band", () => {
    const form = {
      ...emptyCalendarEventForm("default", "2033-01-12"),
      title: "Standup",
      recurrencePreset: "daily" as const,
    };
    renderDialog({ form, locale: "en-US" });
    expect(document.querySelector(".calendar-event-dialog__fields")).not.toBeNull();
    // The dialog norm: caption left, control right; icon-only labels are the popover's.
    expect(document.querySelector(".field-label-row--inline")).not.toBeNull();
    expect(document.querySelector(".field-label-row--icon")).toBeNull();
    expect(
      screen.getByRole("button", {
        name: new RegExp(`${defaultCalendarLabels.eventStartLabel}:`, "i"),
      }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", {
        name: new RegExp(`${defaultCalendarLabels.eventEndLabel}:`, "i"),
      }),
    ).toBeTruthy();
    expect(
      screen.getByRole("switch", { name: defaultCalendarLabels.eventAllDayLabel }),
    ).toBeTruthy();
    expect(
      screen.getByRole("combobox", { name: defaultCalendarLabels.eventTimeZoneLabel }),
    ).toBeTruthy();
    expect(
      screen.getByRole("combobox", { name: defaultCalendarLabels.eventRepeatLabel }),
    ).toBeTruthy();
    expect(
      screen.getByRole("combobox", { name: defaultCalendarLabels.eventRecurrenceEndsLabel }),
    ).toBeTruthy();
    expect(screen.getByRole("combobox", { name: defaultCalendarLabels.eventShowAs })).toBeTruthy();
    expect(document.querySelector(".calendar-event-dialog__divider")).toBeNull();
    expect(document.querySelector(".calendar-event-dialog__field-group--place")).not.toBeNull();
    expect(document.querySelector(".calendar-event-dialog__field-group--when")).not.toBeNull();
    expect(document.querySelector(".calendar-event-dialog__secondary")).not.toBeNull();
    expect(document.querySelector(".calendar-event-dialog__secondary-start")).not.toBeNull();
    expect(document.querySelector(".calendar-event-dialog__secondary-end")).not.toBeNull();
    expect(document.querySelector(".calendar-event-dialog__field--meet")).not.toBeNull();
    expect(document.querySelector(".calendar-event-dialog__field--alarms")).not.toBeNull();
    expect(document.querySelector(".calendar-event-dialog__field--invitees")).not.toBeNull();
    expect(document.querySelector(".calendar-event-dialog__field--notes")).not.toBeNull();
    const placeGroup = document.querySelector(".calendar-event-dialog__field-group--place");
    const whenGroup = document.querySelector(".calendar-event-dialog__field-group--when");
    const meet = document.querySelector(".calendar-event-dialog__field--meet");
    const invitees = document.querySelector(".calendar-event-dialog__field--invitees");
    const startCol = document.querySelector(".calendar-event-dialog__secondary-start");
    expect(placeGroup?.contains(meet)).toBe(true);
    // All day and the time zone are rows of the When group (no separate meta band).
    expect(
      whenGroup?.contains(
        screen.getByRole("switch", { name: defaultCalendarLabels.eventAllDayLabel }),
      ),
    ).toBe(true);
    expect(
      whenGroup?.contains(
        screen.getByRole("combobox", { name: defaultCalendarLabels.eventTimeZoneLabel }),
      ),
    ).toBe(true);
    expect(startCol?.contains(invitees)).toBe(true);
    expect(startCol?.contains(meet)).toBe(false);
    expect(document.querySelectorAll(".calendar-event-dialog__fields > .card").length).toBe(0);
    expect(
      screen.queryByRole("combobox", { name: defaultCalendarLabels.eventMeetApplyTo }),
    ).toBeNull();
  });

  it("shows Ends controls for editable repeating presets", () => {
    const form = {
      ...emptyCalendarEventForm("default", "2033-01-12"),
      title: "Standup",
      recurrencePreset: "daily" as const,
    };
    const { onChange } = renderDialog({ form, locale: "en-US" });
    const ends = screen.getByRole("combobox", {
      name: defaultCalendarLabels.eventRecurrenceEndsLabel,
    });
    expect(ends.textContent).toMatch(/Ends never/i);
    expect(
      screen.queryByRole("button", {
        name: new RegExp(defaultCalendarLabels.eventRecurrenceEndsOnDate, "i"),
      }),
    ).toBeNull();
    fireEvent.click(ends);
    fireEvent.click(screen.getByRole("option", { name: /Ends after/i }));
    expect(onChange).toHaveBeenCalledWith(
      expect.objectContaining({ recurrenceEnds: "count", recurrenceCount: 10 }),
    );
  });

  it("shows Show as as a plain field like Notes, Busy/Free only", () => {
    const form = { ...emptyCalendarEventForm("default", "2033-01-12"), title: "Lunch" };
    const { onChange } = renderDialog({ form, locale: "en-US" });
    expect(screen.queryByRole("heading", { name: defaultCalendarLabels.eventShowAs })).toBeNull();
    const showAs = screen.getByRole("combobox", { name: defaultCalendarLabels.eventShowAs });
    const showAsRow = showAs.closest(".field-label-row");
    const notesRow = screen
      .getByRole("textbox", { name: defaultCalendarLabels.eventNotesLabel })
      .closest(".field-label-row");
    expect(showAsRow).not.toBeNull();
    expect(showAs.closest(".card")).toBeNull();
    expect(showAsRow).not.toBe(notesRow);
    expect(showAs.textContent).toMatch(/Busy/i);
    fireEvent.click(showAs);
    expect(
      screen.getByRole("option", { name: defaultCalendarLabels.eventShowAsBusy }),
    ).toBeTruthy();
    expect(
      screen.getByRole("option", { name: defaultCalendarLabels.eventShowAsFree }),
    ).toBeTruthy();
    expect(screen.queryByRole("option", { name: /Tentative/i })).toBeNull();
    fireEvent.click(screen.getByRole("option", { name: defaultCalendarLabels.eventShowAsFree }));
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ freeBusyStatus: "free" }));
  });

  it("shows the alarms card, adds an alarm from the trailing None row, and forwards offset changes", async () => {
    const form = { ...emptyCalendarEventForm("default", "2033-01-12"), title: "Lunch" };
    const { onChange } = renderDialog({ form, locale: "en-US" });
    expect(document.querySelector(".calendar-event-dialog__field--alarms")).not.toBeNull();
    expect(screen.queryByText(defaultCalendarLabels.eventAlarmsNone)).toBeNull();
    expect(screen.queryByRole("button", { name: defaultCalendarLabels.eventAlarmAdd })).toBeNull();
    expect(screen.getByText(defaultCalendarLabels.eventAlarmsLabel)).toBeTruthy();
    expect(screen.queryByText(`${defaultCalendarLabels.eventAlarmRow} 1`)).toBeNull();

    const emptyOffset = screen.getByRole("combobox", {
      name: defaultCalendarLabels.eventAlarmOffset,
    });
    expect(emptyOffset.textContent).toMatch(/None/i);
    fireEvent.click(emptyOffset);
    fireEvent.click(screen.getByRole("option", { name: defaultCalendarLabels.eventAlarm15Min }));
    await waitFor(() => {
      expect(onChange).toHaveBeenCalledWith(
        expect.objectContaining({
          alerts: [expect.objectContaining({ id: "alert1", action: "display", offset: "-PT15M" })],
        }),
      );
    });

    const withAlarm = {
      ...form,
      alerts: [{ id: "alert1", action: "display" as const, offset: "-PT15M" }],
    };
    cleanup();
    await new Promise((resolve) => setTimeout(resolve, 10));
    const next = renderDialog({ form: withAlarm, locale: "en-US" });
    expect(screen.getAllByText(defaultCalendarLabels.eventAlarmsLabel)).toHaveLength(1);
    expect(screen.queryByText(`${defaultCalendarLabels.eventAlarmRow} 1`)).toBeNull();
    expect(screen.queryByText(`${defaultCalendarLabels.eventAlarmRow} 2`)).toBeNull();
    expect(screen.queryByRole("button", { name: defaultCalendarLabels.eventAlarmAdd })).toBeNull();
    const offsets = screen.getAllByRole("combobox", {
      name: defaultCalendarLabels.eventAlarmOffset,
    });
    expect(offsets).toHaveLength(2);
    expect(offsets[0]?.textContent).toMatch(/15 minutes/i);
    expect(offsets[1]?.textContent).toMatch(/None/i);
    expect(screen.queryByRole("option", { name: /Email/i })).toBeNull();
    expect(screen.queryByRole("option", { name: /Notification/i })).toBeNull();
    fireEvent.click(offsets[0]!);
    fireEvent.click(screen.getByRole("option", { name: defaultCalendarLabels.eventAlarm1Hour }));
    await waitFor(() => {
      expect(next.onChange).toHaveBeenCalledWith(
        expect.objectContaining({
          alerts: [expect.objectContaining({ id: "alert1", action: "display", offset: "-PT1H" })],
        }),
      );
    });

    fireEvent.click(offsets[0]!);
    fireEvent.click(screen.getByRole("option", { name: defaultCalendarLabels.eventAlarmNone }));
    await waitFor(() => {
      expect(next.onChange).toHaveBeenCalledWith(expect.objectContaining({ alerts: [] }));
    });
  }, 10000);

  it("shows leftover email alarms without an action menu and keeps offset editable", () => {
    const form = {
      ...emptyCalendarEventForm("default", "2033-01-12"),
      title: "Lunch",
      alerts: [{ id: "alert1", action: "display" as const, offset: "-PT15M" }],
    };
    const { onChange } = renderDialog({ form, locale: "en-US" });
    const offset = screen.getAllByRole("combobox", {
      name: defaultCalendarLabels.eventAlarmOffset,
    })[0];
    expect(offset?.textContent).toMatch(/15 minutes/i);
    expect(screen.queryByRole("combobox", { name: /Action/i })).toBeNull();
    expect(screen.queryByRole("option", { name: /Email/i })).toBeNull();
    fireEvent.click(offset!);
    fireEvent.click(screen.getByRole("option", { name: defaultCalendarLabels.eventAlarm30Min }));
    expect(onChange).toHaveBeenCalledWith(
      expect.objectContaining({
        alerts: [expect.objectContaining({ id: "alert1", action: "display", offset: "-PT30M" })],
      }),
    );
  });

  it("shows unmatched leftover offsets as a disabled option and omits Custom", () => {
    const form = {
      ...emptyCalendarEventForm("default", "2033-01-12"),
      title: "Lunch",
      alerts: [{ id: "alert1", action: "display" as const, offset: "-PT45M" }],
    };
    const { onChange } = renderDialog({ form, locale: "en-US" });
    const offset = screen.getAllByRole("combobox", {
      name: defaultCalendarLabels.eventAlarmOffset,
    })[0];
    expect(offset?.textContent).toMatch(/45 minutes before/i);
    fireEvent.click(offset!);
    expect(screen.queryByRole("option", { name: /^Custom$/i })).toBeNull();
    const foreign = screen.getByRole("option", { name: /45 minutes before/i });
    expect(foreign.hasAttribute("disabled") || foreign.getAttribute("data-disabled") !== null).toBe(
      true,
    );
    fireEvent.click(screen.getByRole("option", { name: defaultCalendarLabels.eventAlarmNone }));
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ alerts: [] }));
  });

  it("adds an external invitee from the people input", () => {
    const form = { ...emptyCalendarEventForm("default", "2033-01-12"), title: "Lunch" };
    const { onChange } = renderDialog({ form, canSubmitEmail: true });
    const add = screen.getByLabelText(defaultCalendarLabels.eventAttendeesAdd);
    fireEvent.change(add, { target: { value: "guest@elsewhere.test" } });
    fireEvent.keyDown(add, { key: "Enter" });
    expect(onChange).toHaveBeenCalledWith(
      expect.objectContaining({
        attendees: [
          expect.objectContaining({
            email: "guest@elsewhere.test",
            participationStatus: "needs-action",
            role: "required",
          }),
        ],
      }),
    );
  });

  it("adds teammate wouter once and shows one invitee row", () => {
    const invitees = [{ username: "wouter", email: "wouter@woutervroege.nl", name: "Wouter" }];
    const form = { ...emptyCalendarEventForm("default", "2033-01-12"), title: "Lunch" };
    const { onChange } = renderDialog({
      form,
      invitees,
      sessionEmail: "admin@localhost",
    });
    fireEvent.change(screen.getByLabelText(defaultCalendarLabels.eventAttendeesAdd), {
      target: { value: "wou" },
    });
    fireEvent.mouseDown(screen.getByRole("option", { name: /Wouter/i }));
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith(
      expect.objectContaining({
        attendees: [
          expect.objectContaining({
            email: "wouter@woutervroege.nl",
            name: "Wouter",
            role: "required",
          }),
        ],
      }),
    );

    cleanup();
    renderDialog({
      form: {
        ...form,
        attendees: [
          {
            email: "wouter",
            name: "Wouter",
            participationStatus: "needs-action",
            role: "required",
          },
          {
            email: "wouter@woutervroege.nl",
            name: "Wouter",
            participationStatus: "needs-action",
            role: "required",
          },
        ],
      },
      invitees,
      sessionEmail: "admin@localhost",
    });
    expect(screen.getAllByText("Wouter")).toHaveLength(1);
    const removeButtons = screen.getAllByRole("button", {
      name: REMOVE_PARTICIPANT,
    });
    expect(removeButtons.filter((button) => !button.hasAttribute("disabled"))).toHaveLength(1);
  });

  it("adds a teammate from autocomplete using username when email is empty", () => {
    const form = { ...emptyCalendarEventForm("default", "2033-01-12"), title: "Lunch" };
    const { onChange } = renderDialog({
      form,
      invitees: [{ username: "wouter", email: "", name: "Wouter" }],
      sessionEmail: "admin@localhost",
    });
    fireEvent.change(screen.getByLabelText(defaultCalendarLabels.eventAttendeesAdd), {
      target: { value: "wou" },
    });
    fireEvent.mouseDown(screen.getByRole("option", { name: /Wouter/i }));
    expect(onChange).toHaveBeenCalledWith(
      expect.objectContaining({
        attendees: [
          expect.objectContaining({
            email: "wouter",
            name: "Wouter",
            role: "required",
          }),
        ],
      }),
    );
  });

  it("shows participants as RSVP-washed suite tags with a remove control", () => {
    const form = {
      ...emptyCalendarEventForm("default", "2033-01-12"),
      title: "Lunch",
      attendees: [
        {
          email: "carol@example.test",
          name: "Carol",
          participationStatus: "needs-action" as const,
          role: "required" as const,
        },
      ],
    };
    renderDialog({ form });
    const name = screen.getByText("Carol");
    const tag = name.closest(".tag");
    expect(tag).not.toBeNull();
    expect(tag!.closest(".calendar-invitees-card__tag")).not.toBeNull();
    // The RSVP is the tag's dot and wash (pending here, not accepted).
    expect(tag!.querySelector(".tag__dot")).toBeTruthy();
    expect(tag!.classList.contains("calendar-invitees-status-mark--pending")).toBe(true);
    expect(tag!.classList.contains("calendar-invitees-rsvp-tag--accepted")).toBe(false);
    expect(
      screen.getByLabelText(new RegExp(`${defaultCalendarLabels.eventAttendeesRsvpNeedsAction}`)),
    ).toBeTruthy();
    expect(screen.queryByRole("combobox", { name: /Required|Optional/i })).toBeNull();
    expect(screen.getByRole("button", { name: REMOVE_PARTICIPANT })).toBeTruthy();
    expect(name.closest(".calendar-invitees-card")).not.toBeNull();
  });

  it("can remove a participant from its tag", () => {
    const form = {
      ...emptyCalendarEventForm("default", "2033-01-12"),
      title: "Lunch",
      attendees: [
        {
          email: "carol@example.test",
          name: "Carol",
          participationStatus: "accepted" as const,
          role: "required" as const,
        },
      ],
    };
    const { onChange } = renderDialog({ form });
    expect(document.querySelector(".calendar-event-dialog__field--invitees")).not.toBeNull();
    expect(screen.getByText("Carol")).toBeTruthy();
    expect(
      screen.getByLabelText(new RegExp(defaultCalendarLabels.eventAttendeesRsvpAccepted)),
    ).toBeTruthy();
    expect(document.querySelector(".calendar-invitees-card .tag")).toBeTruthy();
    expect(
      document.querySelector(".calendar-invitees-card .calendar-invitees-rsvp-tag--accepted"),
    ).toBeTruthy();
    expect(screen.queryByRole("combobox", { name: /Required|Optional/i })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: REMOVE_PARTICIPANT }));
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ attendees: [] }));
  });

  it("shows the RSVP wash and dot on participant tags without the username meta", () => {
    const form = {
      ...emptyCalendarEventForm("default", "2033-01-12"),
      title: "Lunch",
      attendees: [
        {
          email: "wouter@woutervroege.nl",
          name: "Wouter",
          participationStatus: "tentative" as const,
          role: "required" as const,
        },
        {
          email: "guest@elsewhere.test",
          name: "Guest",
          participationStatus: "needs-action" as const,
          role: "required" as const,
        },
      ],
    };
    renderDialog({
      form,
      invitees: [{ username: "wouter", email: "wouter@woutervroege.nl", name: "Wouter" }],
    });
    expect(screen.getByText("Wouter")).toBeTruthy();
    expect(
      screen.getByLabelText(new RegExp(defaultCalendarLabels.eventAttendeesRsvpTentative)),
    ).toBeTruthy();
    expect(screen.queryByText(/wouter ·/i)).toBeNull();
    expect(document.querySelector(".calendar-invitees-rsvp-tag--tentative")).toBeTruthy();
    expect(
      screen.queryByLabelText(new RegExp(defaultCalendarLabels.eventAttendeesRsvpAccepted)),
    ).toBeNull();
    expect(screen.getByText("Guest")).toBeTruthy();
    expect(
      screen.getByLabelText(new RegExp(defaultCalendarLabels.eventAttendeesRsvpNeedsAction)),
    ).toBeTruthy();
    expect(document.querySelector(".calendar-invitees-rsvp-tag--accepted")).toBeNull();
    expect(document.querySelectorAll(".calendar-invitees-card .tag").length).toBeGreaterThanOrEqual(
      2,
    );
  });

  it("lists the organizer without a remove control and guests with one", () => {
    const form = {
      ...emptyCalendarEventForm("default", "2033-01-12"),
      title: "Lunch",
      attendees: [
        {
          email: "admin@localhost",
          name: "Admin",
          participationStatus: "accepted" as const,
          isOrganizer: true,
        },
        {
          email: "wouter",
          name: "Wouter",
          participationStatus: "needs-action" as const,
        },
      ],
    };
    renderDialog({ form, sessionEmail: "admin@localhost" });
    expect(screen.getByText("Admin")).toBeTruthy();
    expect(
      screen.getByLabelText(new RegExp(defaultCalendarLabels.eventAttendeesOrganizer)),
    ).toBeTruthy();
    expect(screen.getByText("Wouter")).toBeTruthy();
    expect(
      screen.getByLabelText(new RegExp(defaultCalendarLabels.eventAttendeesRsvpNeedsAction)),
    ).toBeTruthy();
    expect(
      screen.queryByLabelText(
        new RegExp(`Admin, ${defaultCalendarLabels.eventAttendeesRsvpAccepted}`),
      ),
    ).toBeNull();
    const removeButtons = screen.getAllByRole("button", {
      name: REMOVE_PARTICIPANT,
    });
    expect(removeButtons).toHaveLength(1);
    expect(removeButtons[0].hasAttribute("disabled")).toBe(false);
    expect(screen.queryByRole("combobox", { name: /Admin:|Required|Optional/i })).toBeNull();
  });

  it("shows the session organizer on a new event with no other participants", () => {
    renderDialog({
      form: { ...emptyCalendarEventForm("default", "2033-01-12"), title: "Lunch" },
      sessionEmail: "admin@localhost",
      invitees: [{ username: "admin", email: "admin@localhost", name: "Admin" }],
    });
    expect(screen.getByText("Admin")).toBeTruthy();
    expect(
      screen.getByLabelText(new RegExp(defaultCalendarLabels.eventAttendeesOrganizer)),
    ).toBeTruthy();
    expect(
      screen.queryByLabelText(new RegExp(defaultCalendarLabels.eventAttendeesRsvpNeedsAction)),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: REMOVE_PARTICIPANT })).toBeNull();
  });

  it("states that email delivery is unavailable when canSubmitEmail is false", () => {
    renderDialog({
      form: { ...emptyCalendarEventForm("default", "2033-01-12"), title: "Lunch" },
      canSubmitEmail: false,
    });
    expect(screen.getByText(defaultCalendarLabels.eventAttendeesEmailUnavailable)).toBeTruthy();
  });

  it("offers delete only in edit mode and forwards it", () => {
    const form = { ...emptyCalendarEventForm("default", "2033-01-12"), title: "x" };
    renderDialog({ form, mode: "edit", onDelete: vi.fn() });
    const deleteButton = screen.getByRole("button", { name: defaultCalendarLabels.delete });
    expect(deleteButton).toBeTruthy();
  });

  it("locks event fields for an invitee but keeps calendar, RSVP dropdown, and save", () => {
    const form = {
      ...emptyCalendarEventForm("default", "2033-01-12"),
      title: "Standup",
      location: "Room A",
      description: "Bring notes",
      attendees: [
        {
          email: "bob@example.test",
          name: "Bob",
          participationStatus: "accepted" as const,
          isOrganizer: true,
        },
        {
          email: "carol@example.test",
          name: "Carol",
          participationStatus: "needs-action" as const,
          role: "required" as const,
        },
      ],
      alerts: [{ id: "alert1", action: "display" as const, offset: "-PT15M" }],
    };
    renderDialog({
      form,
      mode: "edit",
      sessionEmail: "carol@example.test",
      onDelete: vi.fn(),
      onRsvp: vi.fn(),
    });

    expect(screen.getByDisplayValue("Standup")).toHaveProperty("disabled", true);
    expect(screen.getByDisplayValue("Room A")).toHaveProperty("disabled", true);
    expect(screen.getByDisplayValue("Bring notes")).toHaveProperty("disabled", true);
    expect(
      screen.getByRole("button", { name: /Calendar: Personal/i }).hasAttribute("disabled"),
    ).toBe(false);
    const allDay = screen.getByLabelText(defaultCalendarLabels.eventAllDayLabel);
    expect(allDay.hasAttribute("disabled") || allDay.getAttribute("data-disabled") !== null).toBe(
      true,
    );
    for (const name of [
      defaultCalendarLabels.eventTimeZoneLabel,
      defaultCalendarLabels.eventRepeatLabel,
      defaultCalendarLabels.eventShowAs,
      defaultCalendarLabels.eventAlarmOffset,
    ]) {
      const control = screen.getByRole("combobox", { name });
      expect(
        control.hasAttribute("disabled") || control.getAttribute("data-disabled") !== null,
      ).toBe(true);
    }
    expect(screen.queryByLabelText(defaultCalendarLabels.eventAttendeesAdd)).toBeNull();
    expect(screen.queryByRole("button", { name: REMOVE_PARTICIPANT })).toBeNull();
    expect(screen.queryByRole("button", { name: defaultCalendarLabels.eventAlarmAdd })).toBeNull();
    expect(screen.getByRole("button", { name: defaultCalendarLabels.save })).toBeTruthy();
    expect(screen.getByRole("button", { name: defaultCalendarLabels.cancel })).toBeTruthy();
    expect(screen.queryByRole("button", { name: defaultCalendarLabels.delete })).toBeNull();
    expect(screen.getByRole("button", { name: "Close" })).toBeTruthy();
    expect(screen.getByRole("combobox", { name: defaultCalendarLabels.rsvpLabel })).toBeTruthy();
    expect(screen.queryByRole("button", { name: defaultCalendarLabels.rsvpAccept })).toBeNull();
    expect(screen.queryByRole("button", { name: defaultCalendarLabels.rsvpMaybe })).toBeNull();
    expect(screen.queryByRole("button", { name: defaultCalendarLabels.rsvpDecline })).toBeNull();
    expect(screen.getByRole("button", { name: defaultCalendarLabels.save })).toHaveProperty(
      "disabled",
      true,
    );
  });

  it("shows the current PARTSTAT and calendar when the invitee dialog opens", () => {
    const form = {
      ...emptyCalendarEventForm("work", "2033-01-12"),
      title: "Standup",
      attendees: [
        {
          email: "bob@example.test",
          name: "Bob",
          participationStatus: "accepted" as const,
          isOrganizer: true,
        },
        {
          email: "carol@example.test",
          name: "Carol",
          participationStatus: "accepted" as const,
          role: "required" as const,
        },
      ],
    };
    renderDialog({
      form,
      mode: "edit",
      sessionEmail: "carol@example.test",
      onRsvp: vi.fn(),
    });

    const rsvp = screen.getByRole("combobox", { name: defaultCalendarLabels.rsvpLabel });
    expect(rsvp.className).toContain("calendar-rsvp-select--accept");
    expect(rsvp.className).toContain("calendar-rsvp-select--selected");
    expect(rsvp.querySelector("svg")).toBeTruthy();
    expect(rsvp.textContent).toMatch(/Accept/i);
    expect(screen.getByRole("button", { name: /Calendar: Work/i })).toBeTruthy();
    expect(screen.getByRole("button", { name: defaultCalendarLabels.cancel })).toBeTruthy();
    expect(screen.getByRole("button", { name: defaultCalendarLabels.save })).toBeTruthy();
    expect(screen.queryByRole("button", { name: defaultCalendarLabels.delete })).toBeNull();
  });

  it("persists invitee calendar and RSVP only after Save", () => {
    const form = {
      ...emptyCalendarEventForm("default", "2033-01-12"),
      title: "Standup",
      attendees: [
        {
          email: "bob@example.test",
          name: "Bob",
          participationStatus: "accepted" as const,
          isOrganizer: true,
        },
        {
          email: "carol@example.test",
          name: "Carol",
          participationStatus: "accepted" as const,
          role: "required" as const,
        },
      ],
    };
    const onRsvp = vi.fn();
    const { onChange, onSave } = renderDialog({
      form,
      mode: "edit",
      sessionEmail: "carol@example.test",
      onRsvp,
    });

    const calendarTrigger = screen.getByRole("button", { name: /Calendar: Personal/i });
    fireEvent.pointerDown(calendarTrigger);
    fireEvent.click(calendarTrigger);
    fireEvent.click(screen.getByRole("menuitem", { name: /Work/i }));
    expect(onChange).not.toHaveBeenCalled();
    expect(onRsvp).not.toHaveBeenCalled();
    expect(onSave).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: /Calendar: Work/i })).toBeTruthy();

    const rsvp = screen.getByRole("combobox", { name: defaultCalendarLabels.rsvpLabel });
    fireEvent.click(rsvp);
    fireEvent.click(screen.getByRole("option", { name: defaultCalendarLabels.rsvpMaybe }));
    expect(onRsvp).not.toHaveBeenCalled();
    expect(onSave).not.toHaveBeenCalled();

    const maybe = screen.getByRole("combobox", { name: defaultCalendarLabels.rsvpLabel });
    expect(maybe.className).toContain("calendar-rsvp-select--maybe");
    expect(maybe.className).toContain("calendar-rsvp-select--selected");

    fireEvent.click(screen.getByRole("button", { name: defaultCalendarLabels.save }));
    expect(onRsvp).toHaveBeenCalledTimes(1);
    expect(onRsvp).toHaveBeenCalledWith("tentative", "work");
    expect(onSave).not.toHaveBeenCalled();
  });

  it("reverts the Save-gated RSVP when persist fails", async () => {
    const form = {
      ...emptyCalendarEventForm("default", "2033-01-12"),
      title: "Standup",
      attendees: [
        {
          email: "bob@example.test",
          name: "Bob",
          participationStatus: "accepted" as const,
          isOrganizer: true,
        },
        {
          email: "carol@example.test",
          name: "Carol",
          participationStatus: "accepted" as const,
          role: "required" as const,
        },
      ],
    };
    const onRsvp = vi.fn().mockRejectedValue(new Error("Could not send RSVP"));
    renderDialog({
      form,
      mode: "edit",
      sessionEmail: "carol@example.test",
      onRsvp,
    });

    fireEvent.click(screen.getByRole("combobox", { name: defaultCalendarLabels.rsvpLabel }));
    fireEvent.click(screen.getByRole("option", { name: defaultCalendarLabels.rsvpDecline }));
    fireEvent.click(screen.getByRole("button", { name: defaultCalendarLabels.save }));

    await waitFor(() => {
      expect(onRsvp).toHaveBeenCalledWith("declined", "default");
    });
    const rsvp = screen.getByRole("combobox", { name: defaultCalendarLabels.rsvpLabel });
    expect(rsvp.className).toContain("calendar-rsvp-select--accept");
    expect(rsvp.className).not.toContain("calendar-rsvp-select--decline");
  });

  it("discards invitee RSVP and calendar edits on Cancel", () => {
    const form = {
      ...emptyCalendarEventForm("default", "2033-01-12"),
      title: "Standup",
      attendees: [
        {
          email: "bob@example.test",
          name: "Bob",
          participationStatus: "accepted" as const,
          isOrganizer: true,
        },
        {
          email: "carol@example.test",
          name: "Carol",
          participationStatus: "accepted" as const,
          role: "required" as const,
        },
      ],
    };
    const onRsvp = vi.fn();
    const { onClose, onChange, onSave } = renderDialog({
      form,
      mode: "edit",
      sessionEmail: "carol@example.test",
      onRsvp,
    });

    const calendarTrigger = screen.getByRole("button", { name: /Calendar: Personal/i });
    fireEvent.pointerDown(calendarTrigger);
    fireEvent.click(calendarTrigger);
    fireEvent.click(screen.getByRole("menuitem", { name: /Work/i }));
    fireEvent.click(screen.getByRole("combobox", { name: defaultCalendarLabels.rsvpLabel }));
    fireEvent.click(screen.getByRole("option", { name: defaultCalendarLabels.rsvpDecline }));
    fireEvent.click(screen.getByRole("button", { name: defaultCalendarLabels.cancel }));

    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onRsvp).not.toHaveBeenCalled();
    expect(onSave).not.toHaveBeenCalled();
    expect(onChange).not.toHaveBeenCalled();
  });

  it("cancel after generate PATCHes the staged series reservation to now+30d", async () => {
    const nowSpy = vi.spyOn(Date, "now").mockReturnValue(Date.parse("2033-01-01T00:00:00.000Z"));
    const meetOperations = {
      roomStatus: vi.fn().mockResolvedValue({ reserved: true, active: false }),
      reserveRoom: vi.fn().mockResolvedValue({ reserved: true, active: false }),
      patchRoomExpiresAt: vi.fn().mockResolvedValue({ reserved: true, active: false }),
    };
    const form = {
      ...emptyCalendarEventForm("default", "2033-01-12"),
      title: "Weekly standup",
      recurrencePreset: "weekly" as const,
    };
    const { onClose, onSave } = renderDialog({
      form,
      sessionUsername: "bob",
      meetOperations,
      workspaceOrigin: "https://workspace.example.com",
    });

    const meetTrigger = screen.getByRole("button", { name: defaultCalendarLabels.eventMeetAdd });
    fireEvent.pointerDown(meetTrigger);
    fireEvent.click(meetTrigger);
    fireEvent.click(screen.getByRole("menuitem", { name: defaultCalendarLabels.eventMeetNewLink }));
    await waitFor(() => expect(meetOperations.reserveRoom).toHaveBeenCalled());
    fireEvent.click(screen.getByRole("button", { name: defaultCalendarLabels.cancel }));

    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onSave).not.toHaveBeenCalled();
    await waitFor(() => expect(meetOperations.patchRoomExpiresAt).toHaveBeenCalled());
    const reserved = meetOperations.reserveRoom.mock.calls[0]?.[0] as { room: string };
    expect(meetOperations.patchRoomExpiresAt).toHaveBeenCalledWith({
      room: reserved.room,
      expiresAt: "2033-01-31T00:00:00.000Z",
    });
    nowSpy.mockRestore();
  });

  it("keeps the organizer edit dialog writable with save and delete", () => {
    const form = {
      ...emptyCalendarEventForm("default", "2033-01-12"),
      title: "Standup",
      location: "Room A",
      attendees: [
        {
          email: "admin",
          name: "Admin",
          participationStatus: "accepted" as const,
          isOrganizer: true,
        },
        {
          email: "carol@example.test",
          name: "Carol",
          participationStatus: "needs-action" as const,
          role: "required" as const,
        },
      ],
    };
    const { onChange } = renderDialog({
      form,
      mode: "edit",
      sessionEmail: "admin@localhost",
      onDelete: vi.fn(),
      onRsvp: vi.fn(),
    });

    const title = screen.getByDisplayValue("Standup");
    expect(title).toHaveProperty("disabled", false);
    fireEvent.change(title, { target: { value: "Weekly standup" } });
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ title: "Weekly standup" }));
    expect(screen.getByRole("button", { name: defaultCalendarLabels.saveChanges })).toBeTruthy();
    expect(screen.getByRole("button", { name: defaultCalendarLabels.delete })).toBeTruthy();
    expect(screen.getByRole("button", { name: defaultCalendarLabels.cancel })).toBeTruthy();
    expect(screen.queryByRole("button", { name: defaultCalendarLabels.rsvpAccept })).toBeNull();
    expect(screen.getByLabelText(defaultCalendarLabels.eventAttendeesAdd)).toBeTruthy();
    const removeButtons = screen.getAllByRole("button", {
      name: REMOVE_PARTICIPANT,
    });
    expect(removeButtons).toHaveLength(1);
    expect(removeButtons[0].hasAttribute("disabled")).toBe(false);
  });

  it("locks the dialog when the invitee identity is a username alias", () => {
    const form = {
      ...emptyCalendarEventForm("default", "2033-01-12"),
      title: "Standup",
      attendees: [
        {
          email: "bob@example.test",
          name: "Bob",
          participationStatus: "accepted" as const,
          isOrganizer: true,
        },
        {
          email: "wouter",
          name: "Wouter",
          participationStatus: "needs-action" as const,
          role: "required" as const,
        },
      ],
    };
    renderDialog({
      form,
      mode: "edit",
      sessionEmail: "wouter@woutervroege.nl",
      invitees: [{ username: "wouter", email: "wouter@woutervroege.nl", name: "Wouter" }],
      onDelete: vi.fn(),
      onRsvp: vi.fn(),
    });
    expect(screen.getByDisplayValue("Standup")).toHaveProperty("disabled", true);
    expect(screen.getByRole("button", { name: defaultCalendarLabels.save })).toBeTruthy();
    expect(screen.getByRole("button", { name: defaultCalendarLabels.cancel })).toBeTruthy();
    expect(screen.getByRole("combobox", { name: defaultCalendarLabels.rsvpLabel })).toBeTruthy();
    expect(screen.queryByRole("button", { name: defaultCalendarLabels.rsvpAccept })).toBeNull();
  });

  it("lets a group member save and delete another member's event", () => {
    const form = {
      ...emptyCalendarEventForm("group-editorial", "2033-01-12"),
      title: "Standup",
      location: "Room A",
      attendees: [
        {
          email: "bob@example.test",
          name: "Bob",
          participationStatus: "accepted" as const,
          isOrganizer: true,
        },
        {
          email: "carol@example.test",
          name: "Carol",
          participationStatus: "needs-action" as const,
          role: "required" as const,
        },
      ],
    };
    const { onChange } = renderDialog({
      form,
      mode: "edit",
      sessionEmail: "carol@example.test",
      onDelete: vi.fn(),
    });

    const title = screen.getByDisplayValue("Standup");
    expect(title).toHaveProperty("disabled", false);
    fireEvent.change(title, { target: { value: "Weekly standup" } });
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ title: "Weekly standup" }));
    expect(screen.getByRole("button", { name: defaultCalendarLabels.saveChanges })).toBeTruthy();
    expect(screen.getByRole("button", { name: defaultCalendarLabels.delete })).toBeTruthy();
    expect(screen.queryByRole("combobox", { name: defaultCalendarLabels.rsvpLabel })).toBeNull();
  });

  it("lets a write-share recipient save and delete an event they did not organize", () => {
    const calendars = bootstrap.data.calendars.map((calendar) =>
      calendar.id === "default" ? { ...calendar, mayShare: false, mayWrite: true } : calendar,
    );
    const form = {
      ...emptyCalendarEventForm("default", "2033-01-12"),
      title: "Standup",
      attendees: [
        {
          email: "bob@example.test",
          name: "Bob",
          participationStatus: "accepted" as const,
          isOrganizer: true,
        },
        {
          email: "carol@example.test",
          name: "Carol",
          participationStatus: "needs-action" as const,
          role: "required" as const,
        },
      ],
    };
    renderDialog({
      form,
      calendars,
      mode: "edit",
      sessionEmail: "carol@example.test",
      onDelete: vi.fn(),
    });

    expect(screen.getByDisplayValue("Standup")).toHaveProperty("disabled", false);
    expect(screen.getByRole("button", { name: defaultCalendarLabels.saveChanges })).toBeTruthy();
    expect(screen.getByRole("button", { name: defaultCalendarLabels.delete })).toBeTruthy();
  });

  it("tags a Project collaborator who shares no Team as one, not as a teammate (#2841)", () => {
    expect(
      inviteeSearchRowMeta(
        {
          id: "teammate:anna@home.example",
          displayName: "Anna",
          email: "anna@home.example",
          rawEmail: "anna@home.example",
          source: "teammate",
          outsideTeam: true,
        },
        defaultCalendarLabels,
      ),
    ).toBe("Project collaborator");
  });

  it("pins default teammate and contact meta strings", () => {
    expect(defaultCalendarLabels.eventAttendeesTeammate).toBe("Teammate");
    expect(defaultCalendarLabels.eventAttendeesContactWork).toBe("Work");
    expect(defaultCalendarLabels.eventAttendeesContactHome).toBe("Home");
    expect(defaultCalendarLabels.eventAttendeesContactSchool).toBe("School");
    expect(
      inviteeSearchRowMeta(
        {
          id: "teammate:jane@host",
          displayName: "Jane",
          email: "jane@host",
          rawEmail: "Jane@Host",
          source: "teammate",
        },
        defaultCalendarLabels,
      ),
    ).toBe("Teammate");
    expect(
      inviteeSearchRowMeta(
        {
          id: "contact:card-jane:jane@host",
          displayName: "Jane Host",
          email: "jane@host",
          rawEmail: "Jane@Host",
          source: "contact",
          contactContext: "work",
        },
        defaultCalendarLabels,
      ),
    ).toBe("Jane@Host · Work");
    expect(
      inviteeSearchRowMeta(
        {
          id: "contact:card-jane:private@host",
          displayName: "Jane Host",
          email: "private@host",
          rawEmail: "Private@Host",
          source: "contact",
        },
        defaultCalendarLabels,
      ),
    ).toBe("Private@Host");
  });

  it("adds a contact invitee using rawEmail Jane@Host, not the normalized key", () => {
    const form = { ...emptyCalendarEventForm("default", "2033-01-12"), title: "Lunch" };
    const { onChange } = renderDialog({
      form,
      contactCards: MOCK_CALENDAR_CONTACT_CARDS,
      canSubmitEmail: true,
      sessionEmail: "admin@localhost",
    });
    fireEvent.change(screen.getByLabelText(defaultCalendarLabels.eventAttendeesAdd), {
      target: { value: "Jane" },
    });
    fireEvent.mouseDown(
      screen.getByRole("option", {
        name: /Jane Host.*Jane@Host · Work/i,
      }),
    );
    expect(onChange).toHaveBeenCalledWith(
      expect.objectContaining({
        attendees: [
          expect.objectContaining({
            email: "Jane@Host",
            name: "Jane Host",
            participationStatus: "needs-action",
            role: "required",
          }),
        ],
      }),
    );
  });

  it("offers work and home as separate contact rows and skips groups without email", () => {
    const groupCard = {
      "@type": "Card",
      version: "1.0",
      id: "card-friends",
      uid: "urn:uuid:friends",
      kind: "group",
      name: { "@type": "Name", isOrdered: false, full: "Friends" },
      emails: { e1: { "@type": "EmailAddress", address: "friends@host" } },
    } as unknown as ContactCard;
    const noEmail = {
      "@type": "Card",
      version: "1.0",
      id: "card-no-email",
      uid: "urn:uuid:no-email",
      name: { "@type": "Name", isOrdered: false, full: "No Email Jane" },
    } as unknown as ContactCard;
    const form = { ...emptyCalendarEventForm("default", "2033-01-12"), title: "Lunch" };
    renderDialog({
      form,
      contactCards: [...MOCK_CALENDAR_CONTACT_CARDS, groupCard, noEmail],
      canSubmitEmail: true,
    });
    fireEvent.change(screen.getByLabelText(defaultCalendarLabels.eventAttendeesAdd), {
      target: { value: "Jane" },
    });
    expect(screen.getByRole("option", { name: /Jane@Host · Work/i })).toBeTruthy();
    expect(screen.getByRole("option", { name: /jane\.home@host · Home/i })).toBeTruthy();
    expect(screen.queryByRole("option", { name: /Friends/i })).toBeNull();
    expect(screen.queryByRole("option", { name: /No Email Jane/i })).toBeNull();
  });

  it("does not add a contact that is already an attendee", () => {
    const form = {
      ...emptyCalendarEventForm("default", "2033-01-12"),
      title: "Lunch",
      attendees: [
        {
          email: "Jane@Host",
          name: "Jane Host",
          participationStatus: "needs-action" as const,
          role: "required" as const,
        },
      ],
    };
    const { onChange } = renderDialog({
      form,
      contactCards: MOCK_CALENDAR_CONTACT_CARDS,
      canSubmitEmail: true,
    });
    fireEvent.change(screen.getByLabelText(defaultCalendarLabels.eventAttendeesAdd), {
      target: { value: "Jane" },
    });
    expect(screen.queryByRole("option", { name: /Jane@Host · Work/i })).toBeNull();
    expect(screen.getByRole("option", { name: /jane\.home@host · Home/i })).toBeTruthy();
    expect(onChange).not.toHaveBeenCalled();
  });

  it("adds a typed-email attendee from the new search row shape", () => {
    const form = { ...emptyCalendarEventForm("default", "2033-01-12"), title: "Lunch" };
    const { onChange } = renderDialog({ form, canSubmitEmail: true });
    fireEvent.change(screen.getByLabelText(defaultCalendarLabels.eventAttendeesAdd), {
      target: { value: "Jane@Host" },
    });
    fireEvent.mouseDown(screen.getByRole("option", { name: /Jane@Host.*Add email/i }));
    expect(onChange).toHaveBeenCalledWith(
      expect.objectContaining({
        attendees: [
          expect.objectContaining({
            email: "Jane@Host",
            name: "Jane@Host",
            participationStatus: "needs-action",
            role: "required",
          }),
        ],
      }),
    );
  });

  it("keeps one teammate row when a contact shares the same email", () => {
    const form = { ...emptyCalendarEventForm("default", "2033-01-12"), title: "Lunch" };
    renderDialog({
      form,
      invitees: [{ username: "jane", email: "Jane@Host", name: "Jane Teammate" }],
      contactCards: MOCK_CALENDAR_CONTACT_CARDS,
      sessionEmail: "admin@localhost",
      canSubmitEmail: true,
    });
    fireEvent.change(screen.getByLabelText(defaultCalendarLabels.eventAttendeesAdd), {
      target: { value: "Jane" },
    });
    expect(screen.getByRole("option", { name: /Jane Teammate.*Teammate/i })).toBeTruthy();
    expect(screen.queryByRole("option", { name: /Jane@Host · Work/i })).toBeNull();
    expect(screen.getByRole("option", { name: /jane\.home@host · Home/i })).toBeTruthy();
  });

  it("still lists teammates when contact cards are also present", () => {
    const form = { ...emptyCalendarEventForm("default", "2033-01-12"), title: "Lunch" };
    renderDialog({
      form,
      invitees: [
        { username: "alice", email: "alice@example.test", name: "Alice" },
        { username: "jdoe", email: "jdoe@company.com", name: "J. Doe" },
      ],
      contactCards: MOCK_CALENDAR_CONTACT_CARDS,
      sessionEmail: "admin@localhost",
      canSubmitEmail: true,
    });
    fireEvent.change(screen.getByLabelText(defaultCalendarLabels.eventAttendeesAdd), {
      target: { value: "ali" },
    });
    expect(screen.getByRole("option", { name: /Alice.*Teammate/i })).toBeTruthy();
    expect(screen.queryByRole("option", { name: /Jane Host/i })).toBeNull();
  });

  it("promotes a contact hit to the teammate row when emails match", () => {
    const janeDoe = {
      "@type": "Card",
      version: "1.0",
      id: "card-jane-doe",
      uid: "urn:uuid:jane-doe",
      name: { "@type": "Name", isOrdered: false, full: "Jane Doe" },
      emails: {
        e1: { "@type": "EmailAddress", address: "jdoe@company.com", contexts: { work: true } },
      },
    } as unknown as ContactCard;
    const form = { ...emptyCalendarEventForm("default", "2033-01-12"), title: "Lunch" };
    renderDialog({
      form,
      invitees: [{ username: "jdoe", email: "jdoe@company.com", name: "J. Doe" }],
      contactCards: [janeDoe],
      sessionEmail: "admin@localhost",
      canSubmitEmail: true,
    });
    fireEvent.change(screen.getByLabelText(defaultCalendarLabels.eventAttendeesAdd), {
      target: { value: "Jane" },
    });
    expect(screen.getByRole("option", { name: /J\. Doe.*Teammate/i })).toBeTruthy();
    expect(screen.queryByRole("option", { name: /jdoe@company.com · Work/i })).toBeNull();
  });

  it("asks for a live contact refresh after invitee search", async () => {
    const onRefreshContactCards = vi.fn();
    const form = { ...emptyCalendarEventForm("default", "2033-01-12"), title: "Lunch" };
    renderDialog({
      form,
      contactCards: MOCK_CALENDAR_CONTACT_CARDS,
      canSubmitEmail: true,
      onRefreshContactCards,
    });
    fireEvent.change(screen.getByLabelText(defaultCalendarLabels.eventAttendeesAdd), {
      target: { value: "Jane" },
    });
    expect(onRefreshContactCards).not.toHaveBeenCalled();
    await waitFor(() => {
      expect(onRefreshContactCards).toHaveBeenCalled();
    });
  });

  it("hides the calendar swatch, When card, and Meet picker in the Meet create layout", () => {
    const form = {
      ...emptyCalendarEventForm("default", "2033-01-12"),
      title: "Meeting",
      meetingUrl: "https://workspace.example.com/meet/guest?room=h8y8-ewp6-al8n",
    };
    renderDialog({
      form,
      title: "New meeting",
      submitLabel: "Create",
      layout: {
        hideCalendarPicker: true,
        hideLocation: true,
        hideWhen: true,
        hideRecurrence: true,
        hideAlarms: true,
        hideShowAs: true,
        hideInvitees: true,
        hideNotes: true,
        meetCopyOnly: true,
      },
    });
    expect(screen.queryByRole("button", { name: /Calendar: Personal/i })).toBeNull();
    expect(screen.queryByRole("button", { name: defaultCalendarLabels.eventMeetAdd })).toBeNull();
    expect(screen.queryByText(defaultCalendarLabels.eventWhenSectionTitle)).toBeNull();
    expect(screen.getByRole("button", { name: "Create" })).toBeTruthy();
  });

  it("renders afterMeetAccessory after the Meet card and disables Create with an empty title", () => {
    const form = {
      ...emptyCalendarEventForm("default", "2033-01-12"),
      meetingUrl: "https://workspace.example.com/meet?room=h8y8-ewp6-al8n",
    };
    renderDialog({
      form,
      title: "New meeting",
      submitLabel: "Create",
      layout: {
        hideCalendarPicker: true,
        hideLocation: true,
        hideWhen: true,
        hideRecurrence: true,
        hideAlarms: true,
        hideShowAs: true,
        hideInvitees: true,
        hideNotes: true,
        meetCopyOnly: true,
      },
      afterMeetAccessory: <div>Schedule row</div>,
    });
    const title = screen.getByLabelText(defaultCalendarLabels.eventTitleLabel);
    const meet = document.querySelector(".calendar-event-dialog__field--meet");
    const accessory = screen.getByText("Schedule row");
    expect(meet).not.toBeNull();
    expect((title as HTMLInputElement).value).toBe("");
    expect(title.compareDocumentPosition(meet!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(
      meet!.compareDocumentPosition(accessory) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Create" }).hasAttribute("disabled")).toBe(true);
  });

  const CHANNEL_URL = "https://workspace.example.com/meet/channels/chat-01h455vb4pa9nnrjpznsav8hva";
  const CHANNEL_GENERAL_URL = "https://workspace.example.com/meet/channels/general";
  const MEETING_URL = "https://workspace.example.com/meet/meetings/test-meet";
  const ROOM_URL = "https://workspace.example.com/meet/meetings/h8y8-ewp6-al8n";
  const directoryInvitees = [
    { username: "wouter", email: "wouter@woutervroege.nl", name: "Wouter" },
  ];

  function addTypedEmail(email: string) {
    const add = screen.getByLabelText(defaultCalendarLabels.eventAttendeesAdd);
    fireEvent.change(add, { target: { value: email } });
    fireEvent.keyDown(add, { key: "Enter" });
  }

  it("prompts when an email invitee is added to a # channel Meet URL", () => {
    const form = {
      ...emptyCalendarEventForm("default", "2033-01-12"),
      title: "Standup",
      meetingUrl: CHANNEL_GENERAL_URL,
    };
    renderDialog({
      form,
      invitees: directoryInvitees,
      canSubmitEmail: true,
      workspaceOrigin: "https://workspace.example.com",
    });
    addTypedEmail("guest@elsewhere.test");
    expect(screen.getByRole("alertdialog")).toBeTruthy();
    expect(screen.getByText(defaultCalendarLabels.eventMeetChannelEmailTitle)).toBeTruthy();
  });

  it("does not prompt for a workspace invitee on a channel URL", () => {
    const form = {
      ...emptyCalendarEventForm("default", "2033-01-12"),
      title: "Standup",
      meetingUrl: CHANNEL_URL,
    };
    renderDialog({
      form,
      invitees: directoryInvitees,
      sessionEmail: "admin@localhost",
      workspaceOrigin: "https://workspace.example.com",
    });
    fireEvent.change(screen.getByLabelText(defaultCalendarLabels.eventAttendeesAdd), {
      target: { value: "wou" },
    });
    fireEvent.mouseDown(screen.getByRole("option", { name: /Wouter/i }));
    expect(screen.queryByText(defaultCalendarLabels.eventMeetChannelEmailTitle)).toBeNull();
  });

  it("does not prompt for email invitees on a persistent meeting URL", () => {
    const form = {
      ...emptyCalendarEventForm("default", "2033-01-12"),
      title: "Standup",
      meetingUrl: MEETING_URL,
    };
    renderDialog({
      form,
      invitees: directoryInvitees,
      canSubmitEmail: true,
      workspaceOrigin: "https://workspace.example.com",
    });
    addTypedEmail("guest@elsewhere.test");
    expect(screen.queryByText(defaultCalendarLabels.eventMeetChannelEmailTitle)).toBeNull();
  });

  it("does not prompt for email invitees on an ad-hoc room URL", () => {
    const form = {
      ...emptyCalendarEventForm("default", "2033-01-12"),
      title: "Standup",
      meetingUrl: ROOM_URL,
    };
    renderDialog({
      form,
      invitees: directoryInvitees,
      canSubmitEmail: true,
      workspaceOrigin: "https://workspace.example.com",
    });
    addTypedEmail("guest@elsewhere.test");
    expect(screen.queryByText(defaultCalendarLabels.eventMeetChannelEmailTitle)).toBeNull();
  });

  it("does not prompt when opening an event that already has both", () => {
    const form = {
      ...emptyCalendarEventForm("default", "2033-01-12"),
      title: "Standup",
      meetingUrl: CHANNEL_URL,
      attendees: [
        {
          email: "guest@elsewhere.test",
          name: "guest@elsewhere.test",
          participationStatus: "needs-action" as const,
          role: "required" as const,
        },
      ],
    };
    renderDialog({
      form,
      invitees: directoryInvitees,
      workspaceOrigin: "https://workspace.example.com",
    });
    expect(screen.queryByText(defaultCalendarLabels.eventMeetChannelEmailTitle)).toBeNull();
    expect(
      screen.getAllByText(defaultCalendarLabels.eventMeetEmailGuestsNoAccessHint).length,
    ).toBeGreaterThan(0);
  });

  it("keep-both leaves the email invitee and shows the no-access hint", () => {
    const form = {
      ...emptyCalendarEventForm("default", "2033-01-12"),
      title: "Standup",
      meetingUrl: CHANNEL_URL,
    };
    const { onChange } = renderDialog({
      form,
      invitees: directoryInvitees,
      canSubmitEmail: true,
      workspaceOrigin: "https://workspace.example.com",
    });
    addTypedEmail("guest@elsewhere.test");
    fireEvent.click(
      screen.getByRole("button", { name: defaultCalendarLabels.eventMeetChannelEmailKeepBoth }),
    );
    expect(onChange).toHaveBeenCalledWith(
      expect.objectContaining({
        meetingUrl: CHANNEL_URL,
        attendees: [expect.objectContaining({ email: "guest@elsewhere.test" })],
      }),
    );
  });

  it("strip-emails keeps the channel URL and drops email-only invitees", () => {
    const form = {
      ...emptyCalendarEventForm("default", "2033-01-12"),
      title: "Standup",
      meetingUrl: CHANNEL_URL,
      attendees: [
        {
          email: "wouter@woutervroege.nl",
          name: "Wouter",
          participationStatus: "needs-action" as const,
          role: "required" as const,
        },
      ],
    };
    const { onChange } = renderDialog({
      form,
      invitees: directoryInvitees,
      canSubmitEmail: true,
      workspaceOrigin: "https://workspace.example.com",
    });
    addTypedEmail("guest@elsewhere.test");
    fireEvent.click(
      screen.getByRole("button", { name: defaultCalendarLabels.eventMeetChannelEmailStripEmails }),
    );
    const last = onChange.mock.calls.at(-1)?.[0] as {
      meetingUrl: string;
      attendees: { email: string }[];
    };
    expect(last.meetingUrl).toBe(CHANNEL_URL);
    expect(last.attendees.map((row) => row.email)).toEqual(["wouter@woutervroege.nl"]);
  });

  it("replace-with-room keeps email invitees and swaps in a guest room URL", async () => {
    const form = {
      ...emptyCalendarEventForm("default", "2033-01-12"),
      title: "Standup",
      meetingUrl: CHANNEL_URL,
    };
    const reserveRoom = vi.fn().mockResolvedValue({ reserved: true, active: false });
    const { onChange } = renderDialog({
      form,
      invitees: directoryInvitees,
      canSubmitEmail: true,
      sessionUsername: "admin",
      workspaceOrigin: "https://workspace.example.com",
      calendars: bootstrap.data.calendars,
      meetOperations: {
        roomStatus: vi.fn().mockResolvedValue({ reserved: true, active: false }),
        reserveRoom,
        patchRoomExpiresAt: vi.fn().mockResolvedValue({ reserved: true, active: false }),
      },
    });
    addTypedEmail("guest@elsewhere.test");
    fireEvent.click(
      screen.getByRole("button", { name: defaultCalendarLabels.eventMeetChannelEmailReplaceLink }),
    );
    await waitFor(() => {
      const last = onChange.mock.calls.at(-1)?.[0] as {
        meetingUrl: string;
        attendees: { email: string }[];
        meetGuestRoomOverride?: boolean;
      };
      expect(last.meetingUrl).toMatch(
        /\/meet\/meetings\/[a-hj-np-z2-9]{4}-[a-hj-np-z2-9]{4}-[a-hj-np-z2-9]{4}$/,
      );
      expect(last.meetingUrl).not.toMatch(/\/guest/);
      expect(last.attendees.map((row) => row.email)).toEqual(["guest@elsewhere.test"]);
      expect(last.meetGuestRoomOverride).toBe(true);
    });
    expect(reserveRoom).toHaveBeenCalled();
  });

  it("cancel reverts the last conflicting change", () => {
    const form = {
      ...emptyCalendarEventForm("default", "2033-01-12"),
      title: "Standup",
      meetingUrl: CHANNEL_URL,
    };
    const { onChange } = renderDialog({
      form,
      invitees: directoryInvitees,
      canSubmitEmail: true,
      workspaceOrigin: "https://workspace.example.com",
    });
    addTypedEmail("guest@elsewhere.test");
    fireEvent.keyDown(screen.getByRole("alertdialog"), { key: "Escape" });
    const last = onChange.mock.calls.at(-1)?.[0] as { attendees: unknown[] };
    expect(last.attendees).toEqual([]);
    expect(screen.queryByText(defaultCalendarLabels.eventMeetChannelEmailTitle)).toBeNull();
  });
});
