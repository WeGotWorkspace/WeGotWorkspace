import { describe, expect, it, vi } from "vitest";
import type { CalendarSchedulingNotification } from "@/lib/api/wgw/calendar-scheduling";
import { isInviteWithoutInboxRow } from "@/lib/notifications/notification-destination";
import { formatNotificationCopy } from "@/notifications-core/src/format-notification-copy";
import { inviteRowsOf } from "@/wegotworkspace/src/dashboard/dashboard-needs-you";

const invite: CalendarSchedulingNotification = {
  id: "n1.ics",
  uid: "uid-1",
  method: "REQUEST",
  title: "Standup",
  organizerEmail: "bob@example.test",
  participationStatus: "needs-action",
};

describe("inviteRowsOf", () => {
  it("keeps an all-day invitation on its own date in every zone", () => {
    const rows = inviteRowsOf(
      [
        {
          id: "a.ics",
          uid: "a",
          method: "REQUEST",
          title: "Holiday",
          organizerEmail: "o@example.test",
          participationStatus: "needs-action",
          start: "2026-12-08T00:00:00Z",
          end: "2026-12-09T00:00:00Z",
          allDay: true,
        },
      ],
      [],
      null,
      () => {},
    );
    expect(rows).toHaveLength(1);
    const item = rows[0].item!;
    for (const zone of ["America/Los_Angeles", "Pacific/Auckland"]) {
      expect(formatNotificationCopy(item, zone).body).toBe("Tue 8 Dec");
    }
  });

  it("gives an invitation without an inbox row its event uid, which opens it without a mark-read", () => {
    const open = vi.fn();
    const [row] = inviteRowsOf([invite], [], null, open);
    expect(row?.item?.id).toBe("uid-1");
    expect(row?.href).toBe("/calendar?invite=uid-1");
    expect(row?.item && isInviteWithoutInboxRow(row.item)).toBe(true);
  });

  it("keeps the inbox row's id when there is one", () => {
    const inbox = {
      id: "77",
      domain: "calendar",
      action: "invite",
      tag: "calendar.invite:uid-1",
      navigate: "/calendar",
      title: "x",
      body: null,
      readAt: null,
      createdAt: "2026-12-09T10:00:00Z",
    };
    const [row] = inviteRowsOf([invite], [inbox], null, vi.fn());
    expect(row?.item?.id).toBe("77");
    expect(row?.item && isInviteWithoutInboxRow(row.item)).toBe(false);
  });
});
