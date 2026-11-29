// @vitest-environment jsdom
import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it } from "vitest";
import type { WgwChatChannel } from "@/lib/api/wgw/meet-chat";
import type { ChatMessage } from "@/lib/models/meet-types";
import { offlineAccountKeyFromUsername, offlineDbForAccount } from "@/lib/offline/core/offline-db";
import {
  rememberExitChatDelete,
  takeExitChatDeletes,
} from "@/lib/offline/meet-chat/meet-chat-exit-deletes";
import {
  enqueueChatSend,
  getCachedChatMessage,
  listMeetChatOutbox,
  readMeetChatBootstrapFromCache,
  upsertChatChannelInCache,
  upsertChatMessageInCache,
  writeMeetChatBootstrapMetaToCache,
} from "@/lib/offline/meet-chat/meet-chat-offline-store";
import {
  meetChatChannelsTable,
  meetChatMessagesTable,
} from "@/lib/offline/meet-chat/meet-chat-schema";
import { DEFAULT_RTC_SETTINGS } from "@/lib/rtc/types";

const username = "alice";

const channel = {
  id: "chat-general",
  name: "General",
  kind: "channel",
  scope: "personal",
  groupSlug: null,
  isSharee: false,
  shareWith: null,
  unreadCount: 0,
  myRights: {
    mayReadItems: true,
    mayWriteAll: true,
    mayWriteOwn: true,
    mayUpdatePrivate: true,
    mayRSVP: true,
    mayAdmin: true,
    mayDelete: true,
    mayShare: true,
  },
} as WgwChatChannel;

const message = (id: string): ChatMessage => ({
  id,
  channelId: "chat-general",
  authorId: "alice",
  authorName: "Alice",
  body: `body of ${id}`,
  createdAt: Date.now(),
  reactions: [],
  mentions: [],
  previews: [],
});

describe("chat deletes sent on page exit", () => {
  beforeEach(async () => {
    localStorage.clear();
    const db = offlineDbForAccount(offlineAccountKeyFromUsername(username));
    await db.outbox.clear();
    await db.meta.clear();
    await meetChatChannelsTable(db).clear();
    await meetChatMessagesTable(db).clear();
    await writeMeetChatBootstrapMetaToCache(
      username,
      { user: { displayName: "Alice", initials: "A", username }, viewerInboxLabel: "me" },
      DEFAULT_RTC_SETTINGS,
    );
    await upsertChatChannelInCache(username, channel);
  });

  it("show as deleted on the next cache read and queue the delete for a replay", async () => {
    await upsertChatMessageInCache(username, message("m1"), false);
    rememberExitChatDelete(username, "m1");
    rememberExitChatDelete(username, "m1");

    const cached = await readMeetChatBootstrapFromCache(username);
    const shown = cached?.messages.find((row) => row.id === "m1");
    expect(shown?.deletedAt).toBeTruthy();
    expect(shown?.body).toBe("");
    expect((await listMeetChatOutbox(username)).map((row) => row.op)).toEqual(["delete"]);
    // Taken once: a later read queues nothing more.
    expect(takeExitChatDeletes(username)).toEqual([]);
    await readMeetChatBootstrapFromCache(username);
    expect(await listMeetChatOutbox(username)).toHaveLength(1);
  });

  it("drop a message whose send was still queued, and queue no delete", async () => {
    await upsertChatMessageInCache(username, message("m2"), true);
    await enqueueChatSend(username, {
      messageId: "m2",
      channelId: "chat-general",
      body: "body of m2",
      parentId: null,
    });
    rememberExitChatDelete(username, "m2");

    await readMeetChatBootstrapFromCache(username);
    expect(await getCachedChatMessage(username, "m2")).toBeUndefined();
    expect(await listMeetChatOutbox(username)).toHaveLength(0);
  });
});
