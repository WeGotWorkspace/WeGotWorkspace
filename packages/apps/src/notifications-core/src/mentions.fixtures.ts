import type { NotificationInboxItem } from "@/lib/models/notifications-types";

/**
 * Mention rows in the shape the server writes them (#2591), for stories and tests of the
 * dashboard. Feed them to the inbox with `NotificationsInboxValueProvider`.
 */
export const MENTION_FIXTURE_ITEMS: readonly NotificationInboxItem[] = [
  {
    id: "m1",
    domain: "docs",
    action: "mentioned",
    data: { actor: "Alice", summary: "plan.md", snippet: "can you check section 2, @bob?" },
    title: "Alice mentioned you on plan.md",
    body: "can you check section 2, @bob?",
    navigate: "/docs?id=fn-0123456789abcdef0123456789abcdef",
    tag: "docs.mentioned:t1",
    readAt: null,
    createdAt: "2026-12-08T09:00:00+00:00",
  },
  {
    id: "m2",
    domain: "sheets",
    action: "mentioned",
    data: { actor: "Carol", summary: "budget.ycsv", snippet: "@bob this total looks off" },
    title: "Carol mentioned you on budget.ycsv",
    body: "@bob this total looks off",
    navigate: "/sheets?id=fn-fedcba9876543210fedcba9876543210",
    tag: "sheets.mentioned:t2",
    readAt: null,
    createdAt: "2026-12-08T10:00:00+00:00",
  },
  {
    id: "m3",
    domain: "tasks",
    action: "mentioned",
    data: { actor: "Alice", summary: "Milk", snippet: "@bob oat or soy?" },
    title: "Alice mentioned you on Milk",
    body: "@bob oat or soy?",
    navigate: "/tasks/state/all?task=t3",
    tag: "tasks.mentioned:t3",
    readAt: "2026-12-08T10:30:00+00:00",
    createdAt: "2026-12-08T08:00:00+00:00",
  },
  {
    id: "m4",
    domain: "chat",
    action: "mentioned",
    data: {
      actor: "Dave",
      channelKind: "channel",
      channelName: "General",
      channelUri: "chat-general",
      snippet: "@bob lunch?",
    },
    title: "Dave mentioned you in #general",
    body: "@bob lunch?",
    navigate: "/meet/chat-general",
    tag: "chat.mentioned:x",
    readAt: null,
    createdAt: "2026-12-08T11:00:00+00:00",
  },
  {
    id: "n1",
    domain: "docs",
    action: "thread_activity",
    data: { actor: "Alice", fileName: "plan.md" },
    title: "Alice left a comment on plan.md",
    body: null,
    navigate: "/docs?id=fn-0123456789abcdef0123456789abcdef",
    tag: null,
    readAt: null,
    createdAt: "2026-12-08T11:30:00+00:00",
  },
];
