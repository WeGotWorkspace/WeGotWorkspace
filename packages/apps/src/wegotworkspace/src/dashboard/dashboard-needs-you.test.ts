import { describe, expect, it, vi } from "vitest";
import type { CalendarSchedulingNotification } from "@/lib/api/wgw/calendar-scheduling";
import { isInviteWithoutInboxRow } from "@/lib/notifications/notification-destination";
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
