import { describe, expect, it } from "vitest";
import type { NotificationInboxItem } from "@/lib/models/notifications-types";
import { consumeRows, type NotificationConsumer } from "@/lib/notifications/notification-consumers";

function row(id: string, navigate: string): NotificationInboxItem {
  return {
    id,
    domain: "chat",
    action: "message_posted",
    title: "t",
    body: null,
    navigate,
    tag: null,
    readAt: null,
    createdAt: null,
  };
}

describe("consumeRows (#2986)", () => {
  it("takes the rows of the surface in view and keeps the rest, each row once", () => {
    const meet: NotificationConsumer = { match: (item) => item.navigate === "/meet/channels/a" };
    const alsoMeet: NotificationConsumer = { match: (item) => item.navigate.startsWith("/meet") };
    const list = [row("1", "/meet/channels/a"), row("2", "/docs"), row("3", "/meet/channels/a")];

    const { kept, taken } = consumeRows(list, [meet, alsoMeet]);

    expect(kept.map((item) => item.id)).toEqual(["2"]);
    expect(taken.get(meet)).toEqual(["1", "3"]);
    expect(taken.has(alsoMeet)).toBe(false);
  });

  it("keeps everything when no surface is in view", () => {
    const hidden: NotificationConsumer = { match: () => false };
    const list = [row("1", "/meet/channels/a")];
    expect(consumeRows(list, [hidden])).toEqual({ kept: list, taken: new Map() });
  });
});
