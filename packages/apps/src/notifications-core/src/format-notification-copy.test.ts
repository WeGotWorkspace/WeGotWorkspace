import { describe, expect, it } from "vitest";
import {
  formatNotificationCopy as formatInZone,
  whenLabel,
} from "@/notifications-core/src/format-notification-copy";

/** The wording tests pin UTC so they read the same on every machine. */
const formatNotificationCopy = (item: Parameters<typeof formatInZone>[0]) =>
  formatInZone(item, "UTC");

describe("formatNotificationCopy", () => {
  it("formats chat.message_posted channel and dm", () => {
    const channel = formatNotificationCopy({
      domain: "chat",
      action: "message_posted",
      title: "legacy",
      body: "legacy",
      data: {
        actor: "Alice",
        channelKind: "channel",
        channelName: "General",
        snippet: "hello team",
        isDm: false,
      },
    });
    expect(channel).toEqual({
      title: "Alice in #general",
      titleActor: "Alice",
      titleRest: " in #general",
      body: "hello team",
    });

    const dm = formatNotificationCopy({
      domain: "chat",
      action: "message_posted",
      title: "legacy",
      body: null,
      data: {
        actor: "Alice",
        channelKind: "dm",
        channelName: "Bob",
        snippet: "halo",
        isDm: true,
      },
    });
    expect(dm).toEqual({
      title: "Alice messaged you",
      titleActor: "Alice",
      titleRest: " messaged you",
      body: "halo",
    });
  });

  it("formats docs.shared with path subtitle", () => {
    const copy = formatNotificationCopy({
      domain: "docs",
      action: "shared",
      title: "legacy",
      body: null,
      data: {
        actor: "bob",
        path: "/users/bob/notes.md",
        fileName: "notes.md",
      },
    });
    expect(copy).toEqual({
      title: "bob shared notes.md",
      titleActor: "bob",
      titleRest: " shared notes.md",
      body: "/users/bob/notes.md",
    });
  });

  it("formats docs, sheets and tasks mentions like the server", () => {
    const base = { title: "legacy", body: null, action: "mentioned" };
    expect(
      formatNotificationCopy({
        ...base,
        domain: "docs",
        data: { actor: "Alice", summary: "plan.md", snippet: "look @bob" },
      }),
    ).toEqual({
      title: "Alice mentioned you on plan.md",
      titleActor: "Alice",
      titleRest: " mentioned you on plan.md",
      body: "look @bob",
    });
    expect(
      formatNotificationCopy({ ...base, domain: "sheets", data: { actor: "Alice" } }).title,
    ).toBe("Alice mentioned you on a spreadsheet");
    expect(
      formatNotificationCopy({ ...base, domain: "tasks", data: { summary: "Milk" } }).title,
    ).toBe("Someone mentioned you on Milk");
  });

  it("formats docs.thread_activity comment and reply", () => {
    const comment = formatNotificationCopy({
      domain: "docs",
      action: "thread_activity",
      title: "legacy",
      body: null,
      data: {
        actor: "Alice",
        fileName: "plan.md",
        kind: "comment",
        isReply: false,
        snippet: "please clarify",
      },
    });
    expect(comment).toEqual({
      title: "Alice commented on plan.md",
      titleActor: "Alice",
      titleRest: " commented on plan.md",
      body: "please clarify",
    });

    const reply = formatNotificationCopy({
      domain: "docs",
      action: "thread_activity",
      title: "legacy",
      body: null,
      data: {
        actor: "Bob",
        fileName: "plan.md",
        kind: "comment",
        isReply: true,
        snippet: "done",
      },
    });
    expect(reply.title).toBe("Bob replied on plan.md");
  });

  it("formats calendar.rsvp, collection shared, task status, chat mention, meet started", () => {
    expect(
      formatNotificationCopy({
        domain: "calendar",
        action: "rsvp",
        title: "legacy",
        body: null,
        data: {
          actor: "Carol",
          summary: "Standup",
          participationStatus: "accepted",
          start: "2030-01-15T10:00:00Z",
          end: "2030-01-15T10:30:00Z",
        },
      }).title,
    ).toBe("Carol accepted Standup");

    expect(
      formatNotificationCopy({
        domain: "calendar",
        action: "shared",
        title: "legacy",
        body: null,
        data: { actor: "Bob", calendarName: "Work", access: "write" },
      }),
    ).toEqual({
      title: "Bob shared Work",
      titleActor: "Bob",
      titleRest: " shared Work",
      body: "calendar access: write",
    });

    expect(
      formatNotificationCopy({
        domain: "tasks",
        action: "status_changed",
        title: "legacy",
        body: null,
        data: {
          actor: "Alice",
          summary: "Pay rent",
          fromStatus: "needs-action",
          toStatus: "completed",
        },
      }).title,
    ).toBe("Alice completed Pay rent");

    expect(
      formatNotificationCopy({
        domain: "tasks",
        action: "assigned",
        title: "legacy",
        body: null,
        data: { actor: "Bob", summary: "Buy milk" },
      }),
    ).toEqual({
      title: "Bob assigned you Buy milk",
      titleActor: "Bob",
      titleRest: " assigned you Buy milk",
      body: null,
    });

    expect(
      formatNotificationCopy({
        domain: "chat",
        action: "mentioned",
        title: "legacy",
        body: null,
        data: {
          actor: "Alice",
          channelKind: "channel",
          channelName: "General",
          snippet: "hey @bob",
          isDm: false,
        },
      }).title,
    ).toBe("Alice mentioned you in #general");

    expect(
      formatNotificationCopy({
        domain: "meet",
        action: "started",
        title: "legacy",
        body: null,
        data: { actor: "Alice", room: "abc-room", roomName: "Standup" },
      }),
    ).toEqual({
      title: "Alice started a meeting",
      titleActor: "Alice",
      titleRest: " started a meeting",
      body: "Standup",
    });
  });

  it("never shows the room id for a meeting started without a room name", () => {
    expect(
      formatNotificationCopy({
        domain: "meet",
        action: "started",
        title: "legacy",
        body: null,
        data: { actor: "Alice", room: "abc-room" },
      }).body,
    ).toBeNull();
  });

  it("reads the photo count of a chat message with no text", () => {
    const chat = (data: Record<string, unknown>) =>
      formatNotificationCopy({
        domain: "chat",
        action: "message_posted",
        title: "legacy",
        body: null,
        data: { actor: "Alice", channelKind: "channel", channelName: "general", ...data },
      }).body;
    expect(chat({ attachmentCount: 3 })).toBe("sent 3 photos");
    expect(chat({ attachmentCount: 1 })).toBe("sent a photo");
    expect(chat({ attachmentCount: 2, fileCount: 1 })).toBe("sent 2 photos and a file");
    expect(chat({ snippet: "hi", attachmentCount: 3 })).toBe("hi");
  });

  it("formats calendar.alert_due and tasks.alert_due when labels", () => {
    const start = "2026-09-12T12:15:00+00:00";
    const end = "2026-09-12T13:15:00+00:00";
    const calendar = formatNotificationCopy({
      domain: "calendar",
      action: "alert_due",
      title: "legacy",
      body: null,
      data: { summary: "Standup", start, end },
    });
    expect(calendar).toEqual({
      title: "Standup",
      body: "Sat 12 Sep · 12:15 – 13:15",
    });

    const task = formatNotificationCopy({
      domain: "tasks",
      action: "alert_due",
      title: "legacy",
      body: null,
      data: { summary: "Pay rent", start: "2026-09-12T12:10:00Z", end: "2026-09-12T12:10:00Z" },
    });
    expect(task.body).toBe("Due Sat 12 Sep · 12:10");
  });

  it("shows an invite's length after its start, the day alone for an all-day event", () => {
    const body = (start: string, end: string | null) =>
      formatNotificationCopy({
        domain: "calendar",
        action: "invite",
        body: null,
        title: "legacy",
        data: { actor: "Nathalie", summary: "Sync", start, end },
      }).body;
    expect(body("2026-12-08T21:37:00Z", "2026-12-08T21:52:00Z")).toBe("Tue 8 Dec · 21:37 · 15 min");
    expect(body("2026-12-08T09:00:00Z", "2026-12-08T10:30:00Z")).toBe(
      "Tue 8 Dec · 09:00 · 1 h 30 min",
    );
    expect(body("2026-12-08", null)).toBe("Tue 8 Dec");
  });

  it("names a video call as the place when an invite has a link but no location", () => {
    const copy = formatNotificationCopy({
      domain: "calendar",
      action: "invite",
      body: null,
      title: "legacy",
      data: {
        actor: "Nathalie",
        summary: "Sync",
        start: "2026-12-08T09:00:00Z",
        url: "https://meet.example/x",
      },
    });
    expect(copy.body).toBe("Tue 8 Dec · 09:00 · Video call");
  });

  it("formats calendar.invite with when and location", () => {
    const copy = formatNotificationCopy({
      domain: "calendar",
      action: "invite",
      title: "legacy",
      body: null,
      data: {
        actor: "Nathalie",
        summary: "Zaterdag Open",
        start: "2026-09-19T09:00:00Z",
        end: "2026-09-19T12:00:00Z",
        location: "Dorpsstraat",
      },
    });
    expect(copy).toEqual({
      title: "Nathalie invited you to Zaterdag Open",
      titleActor: "Nathalie",
      titleRest: " invited you to Zaterdag Open",
      body: "Sat 19 Sep · 09:00 · 3 h · Dorpsstraat",
    });
  });

  it("falls back to stored title/body when data is missing", () => {
    expect(
      formatNotificationCopy({
        domain: "docs",
        action: "shared",
        title: "Stored title",
        body: "Stored body",
        data: null,
      }),
    ).toEqual({ title: "Stored title", body: "Stored body" });
  });
});

describe("whenLabel", () => {
  it("matches PHP day-range shape", () => {
    const start = new Date("2026-09-12T12:15:00Z");
    const end = new Date("2026-09-12T13:15:00Z");
    expect(whenLabel("calendar", start, end, "UTC")).toBe("Sat 12 Sep · 12:15 – 13:15");
  });
});

describe("notification times in the viewer's time zone", () => {
  const invite = (start: string, end: string, timeZone: string) =>
    formatInZone(
      {
        domain: "calendar",
        action: "invite",
        title: "legacy",
        body: null,
        data: { actor: "Nathalie", summary: "Sync", start, end },
      },
      timeZone,
    ).body;

  it("moves an invite into a zone with daylight saving, in winter and summer", () => {
    expect(invite("2026-12-12T22:12:00Z", "2026-12-12T22:42:00Z", "Europe/Amsterdam")).toBe(
      "Sat 12 Dec · 23:12 · 30 min",
    );
    expect(invite("2026-07-12T09:00:00Z", "2026-07-12T10:00:00Z", "Europe/Amsterdam")).toBe(
      "Sun 12 Jul · 11:00 · 1 h",
    );
  });

  it("does not shift in a zone without daylight saving", () => {
    expect(invite("2026-07-12T09:00:00Z", "2026-07-12T10:00:00Z", "Asia/Tokyo")).toBe(
      "Sun 12 Jul · 18:00 · 1 h",
    );
    expect(invite("2026-12-12T09:00:00Z", "2026-12-12T10:00:00Z", "Asia/Tokyo")).toBe(
      "Sat 12 Dec · 18:00 · 1 h",
    );
  });

  it("shows the whole range when the event crosses midnight in the viewer's zone", () => {
    expect(invite("2026-12-12T22:30:00Z", "2026-12-12T23:30:00Z", "Europe/Amsterdam")).toBe(
      "Sat 12 Dec · 23:30 – Sun 13 Dec · 00:30",
    );
    // Same instants are one evening for a viewer in UTC.
    expect(invite("2026-12-12T22:30:00Z", "2026-12-12T23:30:00Z", "UTC")).toBe(
      "Sat 12 Dec · 22:30 · 1 h",
    );
  });

  it("leaves an all-day event on its own date in every zone", () => {
    // The shape the server stores for DTSTART;VALUE=DATE: a date, not an instant.
    const body = (action: string, domain: string, timeZone: string) =>
      formatInZone(
        {
          domain,
          action,
          title: "legacy",
          body: null,
          data: { actor: "N", summary: "Holiday", start: "2026-12-08", end: "2026-12-09" },
        },
        timeZone,
      ).body;
    for (const [domain, action] of [
      ["calendar", "invite"],
      ["calendar", "rsvp"],
      ["calendar", "alert_due"],
    ]) {
      expect(body(action, domain, "America/Los_Angeles")).toBe("Tue 8 Dec");
      expect(body(action, domain, "Pacific/Auckland")).toBe("Tue 8 Dec");
    }
    for (const timeZone of ["America/Los_Angeles", "Pacific/Auckland"]) {
      expect(body("alert_due", "tasks", timeZone)).toBe("Due Tue 8 Dec");
    }
  });

  it("does not treat a span across years as one day", () => {
    const body = formatInZone(
      {
        domain: "calendar",
        action: "alert_due",
        title: "legacy",
        body: null,
        data: { summary: "Long", start: "2026-12-12T10:00:00Z", end: "2037-12-12T10:00:00Z" },
      },
      "UTC",
    ).body;
    expect(body).toBe("Sat 12 Dec · 10:00 – Sat 12 Dec · 10:00");
  });

  it("formats in the runtime's own zone when none is given", () => {
    const local = formatInZone({
      domain: "tasks",
      action: "alert_due",
      title: "legacy",
      body: null,
      data: { summary: "Pay", start: "2026-09-12T12:10:00Z" },
    }).body;
    const d = new Date("2026-09-12T12:10:00Z");
    const hh = String(d.getHours()).padStart(2, "0");
    const mm = String(d.getMinutes()).padStart(2, "0");
    expect(local).toMatch(new RegExp(`· ${hh}:${mm}$`));
  });
});
