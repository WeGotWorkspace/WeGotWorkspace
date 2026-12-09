import { describe, expect, it } from "vitest";
import { notificationDestination } from "@/lib/notifications/notification-destination";

describe("notificationDestination", () => {
  it("opens a calendar invitation on the invitations sidebar", () => {
    expect(
      notificationDestination({
        domain: "calendar",
        action: "invite",
        tag: "calendar.invite:urn:uuid:abc",
        navigate: "/calendar",
      }),
    ).toBe("/calendar?invite=urn%3Auuid%3Aabc");
  });

  it("keeps the server's path for everything else", () => {
    expect(
      notificationDestination({
        domain: "calendar",
        action: "rsvp",
        tag: null,
        navigate: "/calendar",
      }),
    ).toBe("/calendar");
    expect(
      notificationDestination({
        domain: "calendar",
        action: "invite",
        tag: null,
        navigate: "/calendar",
      }),
    ).toBe("/calendar");
  });
});
