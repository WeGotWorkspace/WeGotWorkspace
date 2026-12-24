import { describe, expect, it } from "vitest";
import type { NotificationInboxItem } from "@/lib/models/notifications-types";
import { groupChatNotifications } from "@/notifications-core/src/group-chat-notifications";

function chat(id: string, channelUri: string, createdAt: string): NotificationInboxItem {
  return {
    id,
    domain: "chat",
    action: "message_posted",
    data: { channelUri },
    title: "",
    body: null,
    navigate: "/meet",
    tag: null,
    readAt: null,
    createdAt,
  };
}

const task: NotificationInboxItem = {
  id: "t1",
  domain: "tasks",
  action: "assigned",
  data: {},
  title: "",
  body: null,
  navigate: "/tasks",
  tag: null,
  readAt: null,
  createdAt: "2026-12-08T10:00:00Z",
};

describe("groupChatNotifications", () => {
  it("collapses a channel's messages into its latest one and counts the rest", () => {
    const groups = groupChatNotifications([
      chat("a", "chan-1", "2026-12-08T10:00:00Z"),
      chat("b", "chan-1", "2026-12-08T10:05:00Z"),
      chat("c", "chan-2", "2026-12-08T10:03:00Z"),
      chat("d", "chan-1", "2026-12-08T10:01:00Z"),
    ]);
    expect(groups.map((g) => [g.item.id, g.more, [...g.ids]])).toEqual([
      ["b", 2, ["a", "b", "d"]],
      ["c", 0, ["c"]],
    ]);
  });

  it("leaves anything that is not a chat message a group of one", () => {
    expect(groupChatNotifications([task])).toEqual([{ item: task, more: 0, ids: ["t1"] }]);
  });
});
