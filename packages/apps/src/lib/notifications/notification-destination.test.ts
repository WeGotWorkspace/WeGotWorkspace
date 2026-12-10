import { describe, expect, it } from "vitest";
import {
  isInviteWithoutInboxRow,
  notificationDestination,
} from "@/lib/notifications/notification-destination";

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

  it("opens the event a reply to an invitation is about", () => {
    expect(
      notificationDestination({
        domain: "calendar",
        action: "rsvp",
        tag: "calendar.rsvp:urn:uuid:abc:carol",
        navigate: "/calendar",
        data: { uid: "urn:uuid:abc" },
      }),
    ).toBe("/calendar?event=urn%3Auuid%3Aabc");
  });

  it("knows an invitation made up for the dashboard has no inbox row", () => {
    const tag = "calendar.invite:uid-1";
    expect(
      isInviteWithoutInboxRow({ id: "uid-1", domain: "calendar", action: "invite", tag }),
    ).toBe(true);
    expect(isInviteWithoutInboxRow({ id: "42", domain: "calendar", action: "invite", tag })).toBe(
      false,
    );
  });
});
