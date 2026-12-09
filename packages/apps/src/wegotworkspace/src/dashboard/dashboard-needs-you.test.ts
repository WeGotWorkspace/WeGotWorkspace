import { describe, expect, it } from "vitest";
import { formatNotificationCopy } from "@/notifications-core/src/format-notification-copy";
import { inviteRowsOf } from "@/wegotworkspace/src/dashboard/dashboard-needs-you";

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
});
