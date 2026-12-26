/**
 * @vitest-environment jsdom
 */
import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { offlineAccountKeyFromUsername, offlineDbForAccount } from "@/lib/offline/core/offline-db";
import {
  meetChatChannelsTable,
  meetChatMessagesTable,
} from "@/lib/offline/meet-chat/meet-chat-schema";
import {
  listCachedChatMessages,
  upsertChatChannelInCache,
} from "@/lib/offline/meet-chat/meet-chat-offline-store";
import {
  backfillChatChannelHistory,
  catchUpMissingChatHistory,
  listChatChannelsMissingHistory,
  syncChatChannelMessages,
} from "@/lib/offline/meet-chat/meet-chat-inbound-sync";
import { markItemOpened } from "@/lib/offline/core/opened-items";
import { setStorageMode } from "@/lib/offline/core/storage-policy";

vi.mock("@/lib/api/wgw/meet-chat", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api/wgw/meet-chat")>();
  return {
    ...actual,
    listChatMessages: vi.fn(),
    listChatMessageChanges: vi.fn(),
  };
});

import {
  listChatMessageChanges,
  listChatMessages,
  type WgwChatChannel,
  type WgwChatMessage,
} from "@/lib/api/wgw/meet-chat";

const username = "alice";

function wireChannel(id: string): WgwChatChannel {
  return {
    id,
    name: id,
    kind: "channel",
    scope: "personal",
    groupSlug: null,
    isSharee: false,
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
}

function wireMessage(id: string, body: string, channelId = "chat-general"): WgwChatMessage {
  return {
    id,
    channelId,
    authorId: "bob",
    authorName: "Bob",
    body,
    createdAt: new Date().toISOString(),
    reactions: [],
    mentions: [],
    attachments: [],
    files: [],
    previews: [],
  };
}

const OLDEST = "01A0000000AAAAAAAAAAAAAAAA";
const MIDDLE = "01A0000000BBBBBBBBBBBBBBBB";
const NEWEST = "01A0000000CCCCCCCCCCCCCCCC";

/** Two history pages: the newest page, then one older message. */
function serveHistory() {
  vi.mocked(listChatMessages).mockImplementation(async (_channelId, opts) =>
    opts?.cursor
      ? { list: [wireMessage(OLDEST, "one")], nextCursor: null }
      : {
          list: [wireMessage(MIDDLE, "two"), wireMessage(NEWEST, "three")],
          nextCursor: "older-page",
        },
  );
  vi.mocked(listChatMessageChanges).mockResolvedValue({
    oldState: "",
    newState: "state-1",
    created: [],
    updated: [],
    destroyed: [],
    hasMoreChanges: false,
  });
}

async function cachedBodies(): Promise<string[]> {
  // Messages share a creation time here, so their order is not part of this test.
  return (await listCachedChatMessages(username)).map((row) => row.body).sort();
}

describe("chat history backfill by storage mode", () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    localStorage.clear();
    const db = offlineDbForAccount(offlineAccountKeyFromUsername(username));
    await db.outbox.clear();
    await db.meta.clear();
    await meetChatChannelsTable(db).clear();
    await meetChatMessagesTable(db).clear();
    serveHistory();
  });

  it("pulls the whole history in full, as before", async () => {
    await backfillChatChannelHistory(username, "chat-general");
    expect(await cachedBodies()).toEqual(["one", "three", "two"]);
    expect(listChatMessages).toHaveBeenCalledTimes(2);
  });

  it("pulls only the page of recent messages in lean", async () => {
    setStorageMode("chat", "lean");
    await backfillChatChannelHistory(username, "chat-general");
    expect(await cachedBodies()).toEqual(["three", "two"]);
    expect(listChatMessages).toHaveBeenCalledTimes(1);
  });

  it("keeps the whole history of a channel the user opened earlier in lean", async () => {
    setStorageMode("chat", "lean");
    await markItemOpened(username, "chat", "chat-general");
    await backfillChatChannelHistory(username, "chat-general");
    expect(await cachedBodies()).toEqual(["one", "three", "two"]);
  });

  it("still pulls the whole history of the channel the user has open in lean", async () => {
    setStorageMode("chat", "lean");
    await syncChatChannelMessages(username, "chat-general", { foreground: true });
    expect(await cachedBodies()).toEqual(["one", "three", "two"]);
  });

  it("pages the older history once a channel backfilled in lean is opened", async () => {
    setStorageMode("chat", "lean");
    await backfillChatChannelHistory(username, "chat-general");
    expect(await cachedBodies()).toEqual(["three", "two"]);
    await markItemOpened(username, "chat", "chat-general");
    await syncChatChannelMessages(username, "chat-general");
    expect(await cachedBodies()).toEqual(["one", "three", "two"]);
  });

  it("keeps cached messages older than a capped page", async () => {
    setStorageMode("chat", "lean");
    await syncChatChannelMessages(username, "chat-general", { foreground: true });
    expect(await cachedBodies()).toEqual(["one", "three", "two"]);
    // A background pass with no token left reads one page only.
    const db = offlineDbForAccount(offlineAccountKeyFromUsername(username));
    await db.meta.clear();
    await syncChatChannelMessages(username, "chat-general");
    expect(await cachedBodies()).toEqual(["one", "three", "two"]);
  });

  it("does not list a capped channel nobody opened as missing history", async () => {
    setStorageMode("chat", "lean");
    await upsertChatChannelInCache(username, wireChannel("chat-general"));
    await backfillChatChannelHistory(username, "chat-general");
    expect(await listChatChannelsMissingHistory(username)).toEqual([]);
    vi.mocked(listChatMessages).mockClear();
    await catchUpMissingChatHistory(username);
    expect(listChatMessages).not.toHaveBeenCalled();

    await markItemOpened(username, "chat", "chat-general");
    expect(await listChatChannelsMissingHistory(username)).toEqual(["chat-general"]);
    await catchUpMissingChatHistory(username);
    expect(await cachedBodies()).toEqual(["one", "three", "two"]);
    expect(await listChatChannelsMissingHistory(username)).toEqual([]);
  });

  it("keeps a cached message a capped /changes re-list did not reach", async () => {
    setStorageMode("chat", "lean");
    await backfillChatChannelHistory(username, "chat-general");
    expect(await cachedBodies()).toEqual(["three", "two"]);
    // An older message is cached, and the server edits it.
    await syncChatChannelMessages(username, "chat-general", { foreground: true });
    expect(await cachedBodies()).toEqual(["one", "three", "two"]);
    vi.mocked(listChatMessageChanges).mockResolvedValue({
      oldState: "state-1",
      newState: "state-2",
      created: [],
      updated: [OLDEST],
      destroyed: [],
      hasMoreChanges: false,
    });
    // Not opened and not in the foreground: the re-list reads one page, without OLDEST.
    await syncChatChannelMessages(username, "chat-general");
    expect(await cachedBodies()).toEqual(["one", "three", "two"]);
  });

  it("applies an edit a capped /changes re-list dropped once the channel is opened", async () => {
    await backfillChatChannelHistory(username, "chat-general");
    expect(await cachedBodies()).toEqual(["one", "three", "two"]);
    setStorageMode("chat", "lean");
    vi.mocked(listChatMessageChanges).mockResolvedValue({
      oldState: "state-1",
      newState: "state-2",
      created: [],
      updated: [OLDEST],
      destroyed: [],
      hasMoreChanges: false,
    });
    vi.mocked(listChatMessages).mockImplementation(async (_channelId, opts) =>
      opts?.cursor
        ? { list: [wireMessage(OLDEST, "one edited")], nextCursor: null }
        : {
            list: [wireMessage(MIDDLE, "two"), wireMessage(NEWEST, "three")],
            nextCursor: "older-page",
          },
    );
    await syncChatChannelMessages(username, "chat-general");
    expect(await cachedBodies()).toEqual(["one", "three", "two"]);
    await markItemOpened(username, "chat", "chat-general");
    await syncChatChannelMessages(username, "chat-general");
    expect(await cachedBodies()).toEqual(["one edited", "three", "two"]);
  });

  it("pulls the history of a channel on screen without its opened mark", async () => {
    setStorageMode("chat", "lean");
    await upsertChatChannelInCache(username, wireChannel("chat-general"));
    await backfillChatChannelHistory(username, "chat-general");
    expect(await listChatChannelsMissingHistory(username, "chat-general")).toEqual([
      "chat-general",
    ]);
    await catchUpMissingChatHistory(username, { opened: () => "chat-general" });
    expect(await cachedBodies()).toEqual(["one", "three", "two"]);
    expect(await listChatChannelsMissingHistory(username, "chat-general")).toEqual([]);
  });

  it("pulls the history of a channel capped in lean after a switch to full", async () => {
    setStorageMode("chat", "lean");
    await upsertChatChannelInCache(username, wireChannel("chat-general"));
    await backfillChatChannelHistory(username, "chat-general");
    expect(await listChatChannelsMissingHistory(username)).toEqual([]);
    setStorageMode("chat", "full");
    expect(await listChatChannelsMissingHistory(username)).toEqual(["chat-general"]);
    await catchUpMissingChatHistory(username);
    expect(await cachedBodies()).toEqual(["one", "three", "two"]);
    expect(await listChatChannelsMissingHistory(username)).toEqual([]);
  });

  it("does nothing in off", async () => {
    setStorageMode("chat", "off");
    await syncChatChannelMessages(username, "chat-general");
    expect(listChatMessages).not.toHaveBeenCalled();
    expect(listChatMessageChanges).not.toHaveBeenCalled();
    expect(await cachedBodies()).toEqual([]);
  });
});
