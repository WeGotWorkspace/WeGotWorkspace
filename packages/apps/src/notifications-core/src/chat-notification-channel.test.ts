import { describe, expect, it } from "vitest";
import { chatNotificationChannel } from "./chat-notification-channel";
import type { NotificationInboxItem } from "@/lib/models/notifications-types";

function chat(
  data: Record<string, unknown>,
  extra: Partial<NotificationInboxItem> = {},
): NotificationInboxItem {
  return {
    id: "n1",
    domain: "chat",
    action: "message_posted",
    data,
    title: "t",
    body: null,
    navigate: "/meet",
    tag: null,
    readAt: null,
    createdAt: null,
    ...extra,
  };
}

describe("chatNotificationChannel", () => {
  it("reads the scope from the notification, not from the channel uri", () => {
    // A named group channel does not carry the default `chat-grp` prefix.
    const channel = chatNotificationChannel(
      chat({
        channelUri: "chat-launch",
        channelName: "Launch",
        channelKind: "channel",
        channelScope: "group",
      }),
    );
    expect(channel).toMatchObject({ kind: "channel", scope: "group", name: "Launch" });
  });

  it("is personal when the notification says so", () => {
    const channel = chatNotificationChannel(
      chat({ channelUri: "chat-grp-looks", channelName: "x", channelScope: "personal" }),
    );
    expect(channel?.scope).toBe("personal");
  });

  it("falls back to the Team on rows without a scope", () => {
    expect(
      chatNotificationChannel(chat({ channelUri: "chat-a" }, { groupSlug: "t1" }))?.scope,
    ).toBe("group");
  });

  it("is a meeting channel for the meeting kind", () => {
    expect(
      chatNotificationChannel(chat({ channelUri: "chat-m", channelKind: "meeting" }))?.kind,
    ).toBe("meeting");
  });
});
