/** @vitest-environment jsdom */
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MENTION_FIXTURE_ITEMS } from "@/notifications-core/src/mentions.fixtures";
import { selectMentions, unreadMentionsByApp } from "@/notifications-core/src/mentions";
import {
  NotificationsInboxValueProvider,
  type NotificationsInboxValue,
} from "@/lib/notifications/notifications-inbox-context";
import { useMentions, type UseMentionsResult } from "@/notifications-core/src/use-mentions";
import type { MentionApp } from "@/notifications-core/src/mentions";

function inboxValue(overrides: Partial<NotificationsInboxValue> = {}): NotificationsInboxValue {
  return {
    items: MENTION_FIXTURE_ITEMS,
    unreadCount: 99,
    onOpenItem: vi.fn(),
    onMarkAllRead: vi.fn(),
    markReadWhere: vi.fn(async () => {}),
    onEnablePush: vi.fn(),
    pushEnabled: false,
    soundMuted: false,
    onToggleSoundMute: vi.fn(),
    unreadArrivalNonce: 0,
    ...overrides,
  };
}

function mountHook(app: MentionApp | undefined, value: NotificationsInboxValue | null) {
  const out: { current: UseMentionsResult | null } = { current: null };
  function Probe() {
    out.current = useMentions({ app });
    return null;
  }
  render(
    <NotificationsInboxValueProvider value={value}>
      <Probe />
    </NotificationsInboxValueProvider>,
  );
  return out as { current: UseMentionsResult };
}

describe("selectMentions", () => {
  it("keeps only mention rows, newest first, with a typed model", () => {
    const all = selectMentions(MENTION_FIXTURE_ITEMS);
    expect(all.map((m) => m.id)).toEqual(["m4", "m2", "m1", "m3"]);
    expect(all.find((m) => m.id === "m1")).toEqual({
      id: "m1",
      app: "docs",
      actor: "Alice",
      subject: "plan.md",
      snippet: "can you check section 2, @bob?",
      title: "Alice mentioned you on plan.md",
      navigate: "/docs?id=fn-0123456789abcdef0123456789abcdef",
      projectId: null,
      createdAt: "2026-12-08T09:00:00+00:00",
      unread: true,
    });
  });

  it("maps chat to Meet and names the channel as the subject", () => {
    const chat = selectMentions(MENTION_FIXTURE_ITEMS, { app: "meet" });
    expect(chat).toHaveLength(1);
    expect(chat[0]).toMatchObject({ app: "meet", subject: "General", actor: "Dave" });
  });

  it("filters by app and unread", () => {
    expect(selectMentions(MENTION_FIXTURE_ITEMS, { app: "sheets" }).map((m) => m.id)).toEqual([
      "m2",
    ]);
    expect(selectMentions(MENTION_FIXTURE_ITEMS, { unreadOnly: true }).map((m) => m.id)).toEqual([
      "m4",
      "m2",
      "m1",
    ]);
  });

  it("counts unread per app with a zero for apps without any", () => {
    expect(unreadMentionsByApp(selectMentions(MENTION_FIXTURE_ITEMS))).toEqual({
      docs: 1,
      sheets: 1,
      tasks: 0,
      meet: 1,
    });
  });
});

describe("useMentions", () => {
  afterEach(cleanup);

  it("reads the inbox: everywhere, or in one app", () => {
    const all = mountHook(undefined, inboxValue());
    expect(all.current.mentions).toHaveLength(4);
    expect(all.current.unreadCount).toBe(3);
    expect(all.current.unreadByApp).toEqual({ docs: 1, sheets: 1, tasks: 0, meet: 1 });

    const docs = mountHook("docs", inboxValue());
    expect(docs.current.mentions.map((m) => m.id)).toEqual(["m1"]);
    expect(docs.current.unreadCount).toBe(1);
    expect(docs.current.unreadByApp.sheets).toBe(1);
  });

  it("is empty without an inbox", () => {
    const hook = mountHook(undefined, null);
    expect(hook.current.mentions).toEqual([]);
    expect(hook.current.unreadCount).toBe(0);
  });

  it("marks one mention read, and only a mention row", async () => {
    const markReadWhere = vi.fn(async (_match: (row: never) => boolean) => {});
    const hook = mountHook(undefined, inboxValue({ markReadWhere }));
    await act(() => hook.current.markRead("m1"));
    const match = markReadWhere.mock.calls[0]![0] as (
      row: (typeof MENTION_FIXTURE_ITEMS)[number],
    ) => boolean;
    const hits = MENTION_FIXTURE_ITEMS.filter(match).map((row) => row.id);
    expect(hits).toEqual(["m1"]);
    expect(match(MENTION_FIXTURE_ITEMS.find((row) => row.id === "n1")!)).toBe(false);
  });

  it("marks all mentions of the app read and leaves other apps and other news alone", async () => {
    const markReadWhere = vi.fn(async (_match: (row: never) => boolean) => {});
    const hook = mountHook("docs", inboxValue({ markReadWhere }));
    await act(() => hook.current.markAllRead());
    const match = markReadWhere.mock.calls[0]![0] as (
      row: (typeof MENTION_FIXTURE_ITEMS)[number],
    ) => boolean;
    expect(MENTION_FIXTURE_ITEMS.filter(match).map((row) => row.id)).toEqual(["m1"]);
  });

  it("opens a mention through the inbox, and ignores ids that are not mentions", () => {
    const onOpenItem = vi.fn();
    const hook = mountHook(undefined, inboxValue({ onOpenItem }));
    act(() => hook.current.open("n1"));
    expect(onOpenItem).not.toHaveBeenCalled();
    act(() => hook.current.open("m2"));
    expect(onOpenItem).toHaveBeenCalledWith(MENTION_FIXTURE_ITEMS.find((row) => row.id === "m2"));
  });
});
