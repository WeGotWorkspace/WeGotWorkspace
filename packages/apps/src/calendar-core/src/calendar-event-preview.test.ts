/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { Temporal } from "@/lib/datetime/temporal";
import { calendarEventsToEngineMap } from "@/calendar-core/src/calendar-event-model";
import {
  detailsPopoverAnchorOrigin,
  detailsPopoverShouldDock,
  eventPreviewAlarmSummary,
  eventPreviewInviteeNames,
  eventPreviewNotesExcerpt,
  eventPreviewOccurrenceKey,
  formatEventPreviewWhen,
  formWithEventTimesDraft,
  bindCalendarEventSelected,
  eventSelectedFromEvent,
  resolveCalendarEventPreview,
  resolveLiveEventPreview,
  selectionOriginFromEvent,
  invitationToEventPreview,
  resolveInvitationEventPreview,
  selectionOriginFromElement,
  measureCalendarCreatePreviewOrigin,
} from "@/calendar-core/src/calendar-event-preview";
import { defaultCalendarLabels } from "@/calendar-core/src/calendar-labels";
import { createCalendarAppBootstrap } from "@/lib/api/mock/calendar-bootstrap";
import { writeCalendarDisplayPrefs } from "@/lib/calendar-display-prefs";

const bootstrap = createCalendarAppBootstrap();

afterEach(() => {
  window.localStorage.clear();
});

describe("resolveCalendarEventPreview", () => {
  it("builds a form from a wire master", () => {
    const preview = resolveCalendarEventPreview("dentist", { events: bootstrap.data.events });
    expect(preview?.eventId).toBe("dentist");
    expect(preview?.recurrenceId).toBeUndefined();
    expect(preview?.form.title).toMatch(/dentist/i);
  });

  it("anchors a recurring occurrence to that instance", () => {
    const surfaceEvents = calendarEventsToEngineMap(bootstrap.data.events);
    const preview = resolveCalendarEventPreview("standup::2033-01-12T09:30:00", {
      events: bootstrap.data.events,
      surfaceEvents,
    });
    expect(preview?.eventId).toBe("standup");
    expect(preview?.recurrenceId).toBe("2033-01-12T09:30:00");
    expect(preview?.form.startDate).toBe("2033-01-12");
    expect(eventPreviewOccurrenceKey(preview!)).toBe("standup::2033-01-12T09:30:00");
  });

  it("ignores a pending-deleted master", () => {
    expect(
      resolveCalendarEventPreview("dentist", {
        events: bootstrap.data.events,
        pendingDeletedEventIds: new Set(["dentist"]),
      }),
    ).toBeNull();
  });

  it("opens a preview for a timed event whose start is a UTC Instant (…Z)", () => {
    const dentist = bootstrap.data.events.find((entry) => entry.id === "dentist");
    expect(dentist).toBeDefined();
    const wire = { ...dentist!, start: "2033-01-13T11:00:00Z" };
    expect(() => resolveCalendarEventPreview("dentist", { events: [wire] })).not.toThrow();
    const preview = resolveCalendarEventPreview("dentist", { events: [wire] });
    expect(preview).not.toBeNull();
    expect(preview?.form.startDate).toBe("2033-01-13");
    expect(preview?.form.startTime).toBe("11:00");
    expect(preview?.form.allDay).toBe(false);
  });
});

describe("invitationToEventPreview", () => {
  const invite = {
    id: "invite-1.ics",
    uid: "uid-1",
    method: "REQUEST",
    title: "Standup",
    organizerEmail: "bob@example.test",
    organizerName: "Bob",
    start: "2026-08-20T14:00:00",
    end: "2026-08-20T15:00:00",
    location: "Room 4",
    url: "https://workspace.example.com/meet/guest?room=abcd",
    participationStatus: "needs-action" as const,
    eventId: "missing-copy",
  };

  it("maps inbox fields onto a compact preview form", () => {
    const preview = invitationToEventPreview(invite, {
      untitledLabel: defaultCalendarLabels.untitledEvent,
      defaultCalendarId: "work",
    });
    expect(preview.eventId).toBe("missing-copy");
    expect(preview.form.title).toBe("Standup");
    expect(preview.form.calendarId).toBe("work");
    expect(preview.form.startDate).toBe("2026-08-20");
    expect(preview.form.startTime).toBe("14:00");
    expect(preview.form.endTime).toBe("15:00");
    expect(preview.form.location).toBe("Room 4");
    expect(preview.form.meetingUrl).toContain("meet/guest");
    expect(preview.form.attendees[0]?.email).toBe("bob@example.test");
    expect(preview.form.attendees[0]?.isOrganizer).toBe(true);
  });

  it("prefers the stored incoming-invite calendar over the caller default", () => {
    writeCalendarDisplayPrefs({ inviteCalendarId: "home" });
    const preview = invitationToEventPreview(invite, {
      untitledLabel: defaultCalendarLabels.untitledEvent,
      defaultCalendarId: "work",
      calendars: [
        { id: "work", name: "Work", color: "#0ea5e9", mayWrite: true },
        { id: "home", name: "Home", color: "#22c55e", mayWrite: true },
      ],
    });
    expect(preview.form.calendarId).toBe("home");
  });

  it("falls back when the stored invite calendar is missing or read-only", () => {
    writeCalendarDisplayPrefs({ inviteCalendarId: "gone" });
    const calendars = [
      { id: "work", name: "Work", color: "#0ea5e9", mayWrite: true },
      { id: "family", name: "Family", color: "#f59e0b", mayWrite: false },
    ];
    expect(
      invitationToEventPreview(invite, {
        untitledLabel: defaultCalendarLabels.untitledEvent,
        defaultCalendarId: "work",
        calendars,
      }).form.calendarId,
    ).toBe("work");

    writeCalendarDisplayPrefs({ inviteCalendarId: "family" });
    expect(
      invitationToEventPreview(invite, {
        untitledLabel: defaultCalendarLabels.untitledEvent,
        defaultCalendarId: "work",
        calendars,
      }).form.calendarId,
    ).toBe("work");
  });

  it("treats a date-only start as all-day", () => {
    const preview = invitationToEventPreview(
      { ...invite, start: "2026-08-20", end: "2026-08-21" },
      { untitledLabel: defaultCalendarLabels.untitledEvent },
    );
    expect(preview.form.allDay).toBe(true);
    expect(preview.form.startDate).toBe("2026-08-20");
    expect(preview.form.endDate).toBe("2026-08-21");
  });

  it("prefers the loaded calendar event when the invite copy exists", () => {
    const preview = resolveInvitationEventPreview(
      { ...invite, eventId: "dentist", title: "Inbox dentist" },
      {
        events: bootstrap.data.events,
        untitledLabel: defaultCalendarLabels.untitledEvent,
      },
    );
    expect(preview.eventId).toBe("dentist");
    expect(preview.form.title).toMatch(/dentist/i);
    expect(preview.form.title).not.toBe("Inbox dentist");
  });
});

describe("selectionOriginFromElement", () => {
  it("reads a non-empty client rect", () => {
    const el = {
      getBoundingClientRect: () =>
        ({
          left: 12,
          top: 80,
          width: 280,
          height: 64,
          right: 292,
          bottom: 144,
          x: 12,
          y: 80,
          toJSON: () => ({}),
        }) as DOMRect,
    } as Element;
    expect(selectionOriginFromElement(el)).toEqual({
      left: 12,
      top: 80,
      width: 280,
      height: 64,
    });
  });
});

describe("measureCalendarCreatePreviewOrigin", () => {
  it("finds a create-preview rect across nested shadow roots", () => {
    const preview = document.createElement("div");
    preview.className = "create-preview";
    preview.getBoundingClientRect = () =>
      ({
        left: 40,
        top: 120,
        width: 96,
        height: 180,
        right: 136,
        bottom: 300,
        x: 40,
        y: 120,
        toJSON: () => ({}),
      }) as DOMRect;

    const inner = document.createElement("div");
    const innerShadow = inner.attachShadow({ mode: "open" });
    innerShadow.append(preview);

    const host = document.createElement("div");
    const hostShadow = host.attachShadow({ mode: "open" });
    hostShadow.append(inner);

    expect(measureCalendarCreatePreviewOrigin(host)).toEqual({
      left: 40,
      top: 120,
      width: 96,
      height: 180,
    });
  });
});

describe("resolveLiveEventPreview", () => {
  it("prefers Lit move/resize draft times over the open snapshot", () => {
    const snapshot = resolveCalendarEventPreview("dentist", { events: bootstrap.data.events });
    expect(snapshot).not.toBeNull();
    const live = resolveLiveEventPreview(snapshot!, {
      events: bootstrap.data.events,
      timesDraft: {
        key: "dentist",
        start: Temporal.PlainDateTime.from("2033-01-12T15:00:00"),
        end: Temporal.PlainDateTime.from("2033-01-12T16:00:00"),
        allDay: false,
      },
    });
    expect(live.form.startTime).toBe("15:00");
    expect(live.form.endTime).toBe("16:00");
    expect(formatEventPreviewWhen(live.form, "en-US")).toMatch(/3:00/);
  });

  it("formWithEventTimesDraft maps exclusive all-day ends to inclusive form days", () => {
    const snapshot = resolveCalendarEventPreview("dentist", { events: bootstrap.data.events });
    expect(snapshot).not.toBeNull();
    const form = formWithEventTimesDraft(snapshot!.form, {
      start: Temporal.PlainDateTime.from("2033-01-12T00:00:00"),
      end: Temporal.PlainDateTime.from("2033-01-14T00:00:00"),
      allDay: true,
    });
    expect(form.allDay).toBe(true);
    expect(form.startDate).toBe("2033-01-12");
    expect(form.endDate).toBe("2033-01-13");
  });
});

describe("event preview formatters", () => {
  it("formats a same-day timed range", () => {
    const preview = resolveCalendarEventPreview("dentist", { events: bootstrap.data.events });
    expect(preview).not.toBeNull();
    expect(formatEventPreviewWhen(preview!.form, "en-US")).toMatch(/Jan/);
  });

  it("truncates long notes and lists invitees", () => {
    expect(eventPreviewNotesExcerpt("")).toBeNull();
    expect(eventPreviewNotesExcerpt("Bring slides")).toBe("Bring slides");
    expect(eventPreviewNotesExcerpt("x".repeat(200))?.endsWith("…")).toBe(true);
    expect(
      eventPreviewInviteeNames(
        [
          {
            email: "bob@example.test",
            name: "Bob",
            participationStatus: "accepted",
            isOrganizer: true,
          },
          {
            email: "carol@example.test",
            name: "Carol",
            participationStatus: "accepted",
          },
        ],
        defaultCalendarLabels,
      ),
    ).toBe("Carol");
  });

  it("summarizes alarm offsets with preset labels", () => {
    expect(eventPreviewAlarmSummary([], defaultCalendarLabels)).toBeNull();
    expect(
      eventPreviewAlarmSummary(
        [
          { id: "a1", action: "display", offset: "-PT15M" },
          { id: "a2", action: "display", offset: "-P1D" },
        ],
        defaultCalendarLabels,
      ),
    ).toBe(`${defaultCalendarLabels.eventAlarm15Min}, ${defaultCalendarLabels.eventAlarm1Day}`);
  });
});

describe("eventSelectedFromEvent", () => {
  it("reads key and origin from event-selected", () => {
    const origin = { left: 40, top: 80, width: 160, height: 32 };
    expect(
      eventSelectedFromEvent(
        new CustomEvent("event-selected", { detail: { key: "dentist", origin } }),
      ),
    ).toEqual({ key: "dentist", origin });
  });

  it("returns nothing without a key", () => {
    expect(eventSelectedFromEvent(new CustomEvent("event-selected", { detail: {} }))).toBeNull();
  });
});

describe("bindCalendarEventSelected", () => {
  it("forwards key and origin from event-selected", () => {
    const target = new EventTarget();
    const onEventSelected = vi.fn();
    const unbind = bindCalendarEventSelected(target, onEventSelected);
    const origin = { left: 40, top: 80, width: 160, height: 32 };
    target.dispatchEvent(new CustomEvent("event-selected", { detail: { key: "dentist", origin } }));
    expect(onEventSelected).toHaveBeenCalledWith("dentist", origin);
    unbind();
    target.dispatchEvent(new CustomEvent("event-selected", { detail: { key: "dentist", origin } }));
    expect(onEventSelected).toHaveBeenCalledTimes(1);
  });
});

describe("selectionOriginFromEvent", () => {
  it("prefers the event-card rect from event-selected detail", () => {
    const origin = selectionOriginFromEvent(
      new CustomEvent("event-selected", {
        detail: { key: "dentist", origin: { left: 40, top: 80, width: 160, height: 32 } },
      }),
    );
    expect(origin).toEqual({ left: 40, top: 80, width: 160, height: 32 });
  });

  it("returns nothing when event-selected has no card origin", () => {
    expect(
      selectionOriginFromEvent(new CustomEvent("event-selected", { detail: { key: "dentist" } })),
    ).toBeUndefined();
  });
});

describe("detailsPopoverShouldDock", () => {
  it("docks a tall compact-month cell origin and leaves a card-sized origin undocked", () => {
    expect(detailsPopoverShouldDock({ left: 120, top: 80, width: 48, height: 140 })).toBe(true);
    expect(detailsPopoverShouldDock({ left: 48, top: 96, width: 180, height: 36 })).toBe(false);
  });

  it("leaves a tall week-view segment undocked so the popover stays compact", () => {
    expect(detailsPopoverShouldDock({ left: 420, top: 160, width: 168, height: 420 })).toBe(false);
    expect(detailsPopoverShouldDock({ left: 280, top: 48, width: 336, height: 520 })).toBe(false);
  });

  it("does not dock from viewport alone (portrait iPad keeps an anchored popover)", () => {
    const matchMedia = vi.fn((query: string) => ({
      matches:
        query.includes("orientation: portrait") ||
        query.includes("max-width: 48rem") ||
        query.includes("max-width: 40rem") ||
        query.includes("max-width: 767px"),
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }));
    const previous = globalThis.matchMedia;
    globalThis.matchMedia = matchMedia as unknown as typeof globalThis.matchMedia;
    try {
      expect(detailsPopoverShouldDock({ left: 48, top: 96, width: 180, height: 36 })).toBe(false);
      expect(detailsPopoverShouldDock(undefined)).toBe(false);
    } finally {
      globalThis.matchMedia = previous;
    }
  });
});

describe("detailsPopoverAnchorOrigin", () => {
  it.each([
    {
      name: "narrow origin unchanged",
      origin: { left: 48, top: 96, width: 120, height: 36 },
      dir: "ltr" as const,
      expected: { left: 48, top: 96, width: 120, height: 36 },
    },
    {
      name: "wide LTR clamps from the left",
      origin: { left: 80, top: 140, width: 920, height: 36 },
      dir: "ltr" as const,
      expected: { left: 80, top: 140, width: 160, height: 36 },
    },
    {
      name: "wide RTL clamps from the right",
      origin: { left: 80, top: 140, width: 920, height: 36 },
      dir: "rtl" as const,
      expected: { left: 840, top: 140, width: 160, height: 36 },
    },
    {
      name: "height still clamped",
      origin: { left: 420, top: 160, width: 168, height: 420 },
      dir: "ltr" as const,
      expected: { left: 420, top: 160, width: 160, height: 40 },
    },
  ])("$name", ({ origin, dir, expected }) => {
    expect(detailsPopoverAnchorOrigin(origin, dir)).toEqual(expected);
  });
});

describe("eventPreviewNotesExcerpt links", () => {
  it("never cuts inside a URL", () => {
    const url = `https://example.test/${"a".repeat(60)}`;
    const text = `${"x".repeat(140)} ${url} tail ${"y".repeat(50)}`;
    const excerpt = eventPreviewNotesExcerpt(text) ?? "";
    expect(excerpt).toContain(url);
    expect(excerpt.endsWith("…")).toBe(true);
  });
});
