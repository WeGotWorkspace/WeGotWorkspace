/**
 * @vitest-environment jsdom
 */
import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { JmapClient, MockJmapServer } from "@/lib/jmap-client";
import { offlineAccountKeyFromUsername, offlineDbForAccount } from "@/lib/offline/core/offline-db";
import { markItemOpened } from "@/lib/offline/core/opened-items";
import { setStorageMode } from "@/lib/offline/core/storage-policy";
import {
  meetChatChannelsTable,
  meetChatMessagesTable,
} from "@/lib/offline/meet-chat/meet-chat-schema";
import {
  enqueueChatEdit,
  isChatChannelBackfilled,
  isChatChannelHistoryCapped,
  listCachedChatChannels,
  listCachedChatMessages,
  MEET_CHAT_JMAP_STATE_SCOPES,
  readMeetChatSyncToken,
  createChatMessageIfAbsent,
  writeMeetChatSyncToken,
} from "@/lib/offline/meet-chat/meet-chat-offline-store";
import {
  catchUpMissingChatHistory,
  syncChatChannelMessages,
  syncMeetChatInbound,
} from "@/lib/offline/meet-chat/meet-chat-inbound-sync";
import { readMeetChatCursor } from "@/lib/offline/meet-chat/meet-chat-jmap-pull";
import {
  listUnconfirmedChatMessageIds,
  unconfirmedStampNow,
} from "@/lib/offline/meet-chat/meet-chat-unconfirmed";
import type { WgwChatChannel, WgwChatMessage } from "@/lib/api/wgw/meet-chat";

vi.mock("@/lib/api/wgw/meet-chat-jmap", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api/wgw/meet-chat-jmap")>();
  return { ...actual, meetChatJmap: vi.fn() };
});

import { meetChatJmap } from "@/lib/api/wgw/meet-chat-jmap";

const username = "alice";

function channel(id: string): WgwChatChannel {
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

let seq = 0;
/** Ascending ULID-shaped ids, so storage order and id order agree. */
function messageId(): string {
  seq += 1;
  return `01A0000000${String(seq).padStart(16, "0")}`;
}

function message(channelId: string, body: string, id = messageId()): WgwChatMessage {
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

let server: MockJmapServer;

function seedChannels(count: number, messagesEach = 1): string[] {
  const ids: string[] = [];
  for (let i = 0; i < count; i += 1) {
    const id = `chat-${i}`;
    ids.push(id);
    server.seedRecord("ChatChannel", channel(id) as never);
    for (let m = 0; m < messagesEach; m += 1) {
      server.seedRecord("ChatMessage", message(id, `${id} #${m}`) as never);
    }
  }
  return ids;
}

function methodNames(): string[] {
  return server.methodCalls.map(([name]) => name);
}

function resetCounts(): void {
  server.requestCount = 0;
  server.methodCalls.length = 0;
}

async function bodies(): Promise<string[]> {
  return (await listCachedChatMessages(username)).map((row) => row.body).sort();
}

describe("chat inbound over JMAP (#3218)", () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    localStorage.clear();
    setStorageMode("chat", "full");
    const db = offlineDbForAccount(offlineAccountKeyFromUsername(username));
    await db.outbox.clear();
    await db.meta.clear();
    await meetChatChannelsTable(db).clear();
    await meetChatMessagesTable(db).clear();
    server = new MockJmapServer();
    const client = new JmapClient({ sessionUrl: server.sessionUrl, fetch: server.fetch });
    vi.mocked(meetChatJmap).mockImplementation(async () => {
      if (!client.isConnected) await client.connect();
      return { client, accountId: server.accountId };
    });
  });

  it("a first visit lists the channels, then every history in one batched request", async () => {
    seedChannels(10, 2);

    const result = await syncMeetChatInbound(username);

    expect(result.changed).toBe(true);
    // One snapshot, then ten channels' query + get fit one request (32 calls).
    expect(server.requestCount).toBe(2);
    expect((await listCachedChatChannels(username)).length).toBe(10);
    expect((await listCachedChatMessages(username)).length).toBe(20);
    expect(await isChatChannelBackfilled(username, "chat-9")).toBe(true);
    expect(await readMeetChatCursor(username)).toEqual({
      ChatChannel: server.state,
      ChatMessage: server.state,
    });
  });

  it("opening Meet again is one request, whatever the number of channels", async () => {
    const ids = seedChannels(40);
    await syncMeetChatInbound(username);
    resetCounts();

    server.remoteUpsertRecord("ChatMessage", message(ids[3]!, "new in 3") as never);
    server.remoteUpsertRecord("ChatMessage", message(ids[39]!, "new in 39") as never);
    await syncMeetChatInbound(username);

    expect(server.requestCount).toBe(1);
    expect(methodNames()).toEqual([
      "ChatChannel/changes",
      "ChatChannel/get",
      "ChatChannel/get",
      "ChatMessage/changes",
      "ChatMessage/get",
      "ChatMessage/get",
    ]);
    expect(await bodies()).toEqual(expect.arrayContaining(["new in 3", "new in 39"]));
  });

  it("an edit and a delete arrive with the same round", async () => {
    const [id] = seedChannels(1, 0);
    const kept = message(id!, "kept");
    const gone = message(id!, "gone");
    server.seedRecord("ChatMessage", kept as never);
    server.seedRecord("ChatMessage", gone as never);
    await syncMeetChatInbound(username);
    resetCounts();

    server.remoteUpsertRecord("ChatMessage", { ...kept, body: "kept, edited" } as never);
    server.remoteDestroyRecord("ChatMessage", gone.id);
    await syncMeetChatInbound(username);

    expect(server.requestCount).toBe(1);
    expect(await bodies()).toEqual(["kept, edited"]);
  });

  it("a new channel gets its history after the round", async () => {
    seedChannels(2);
    await syncMeetChatInbound(username);
    resetCounts();

    server.remoteUpsertRecord("ChatChannel", channel("chat-new") as never);
    server.seedRecord("ChatMessage", message("chat-new", "older in new") as never);
    await syncMeetChatInbound(username);

    // The round, then the new channel's history.
    expect(server.requestCount).toBe(2);
    expect(await bodies()).toContain("older in new");
    expect(await isChatChannelBackfilled(username, "chat-new")).toBe(true);
  });

  it("batches histories by maxCallsInRequest", async () => {
    server.maxCallsInRequest = 8;
    seedChannels(10);

    await syncMeetChatInbound(username);

    // The snapshot, then 4 channels (8 calls) per request: 4 + 4 + 2.
    expect(server.requestCount).toBe(4);
    expect((await listCachedChatMessages(username)).length).toBe(10);
  });

  it("a removed channel leaves the cache with the round", async () => {
    seedChannels(3);
    await syncMeetChatInbound(username);

    server.remoteDestroyRecord("ChatChannel", "chat-1");
    await syncMeetChatInbound(username);

    expect((await listCachedChatChannels(username)).map((row) => row.id).sort()).toEqual([
      "chat-0",
      "chat-2",
    ]);
  });

  it("lists everything again when the server cannot calculate changes", async () => {
    const [id] = seedChannels(1, 0);
    const stale = message(id!, "removed while away");
    server.seedRecord("ChatMessage", stale as never);
    await syncMeetChatInbound(username);

    // The message disappears without a change-log entry the cursor could read.
    server.records.get("ChatMessage")!.delete(stale.id);
    server.seedRecord("ChatMessage", message(id!, "still here") as never);
    await writeMeetChatSyncToken(username, MEET_CHAT_JMAP_STATE_SCOPES.ChatMessage, "pruned");
    const result = await syncMeetChatInbound(username);

    expect(result.usedFullResync).toBe(true);
    expect(await bodies()).toEqual(["still here"]);
  });

  it("a device with the old per-channel tokens starts with a snapshot", async () => {
    seedChannels(2);
    await writeMeetChatSyncToken(username, "chat-0", "rest-token");

    const result = await syncMeetChatInbound(username);

    expect(result.usedFullResync).toBe(true);
    expect((await listCachedChatMessages(username)).length).toBe(2);
  });

  it("a queued edit keeps the cursor until the edit is sent", async () => {
    const [id] = seedChannels(1, 0);
    const row = message(id!, "original");
    server.seedRecord("ChatMessage", row as never);
    await syncMeetChatInbound(username);
    const before = await readMeetChatSyncToken(username, MEET_CHAT_JMAP_STATE_SCOPES.ChatMessage);
    await enqueueChatEdit(username, { messageId: row.id, body: "mine, queued" });

    server.remoteUpsertRecord("ChatMessage", { ...row, body: "theirs" } as never);
    await syncMeetChatInbound(username);

    expect(await readMeetChatSyncToken(username, MEET_CHAT_JMAP_STATE_SCOPES.ChatMessage)).toBe(
      before,
    );
  });

  it("keeps the recent window in lean mode, and the whole history of an opened channel", async () => {
    setStorageMode("chat", "lean");
    seedChannels(1, 0);
    server.seedRecord("ChatChannel", channel("chat-open") as never);
    for (let i = 0; i < 250; i += 1) {
      server.seedRecord("ChatMessage", message("chat-0", `quiet ${i}`) as never);
      server.seedRecord("ChatMessage", message("chat-open", `open ${i}`) as never);
    }
    await markItemOpened(username, "chat", "chat-open");

    await syncMeetChatInbound(username);

    const rows = await listCachedChatMessages(username);
    expect(rows.filter((row) => row.channelId === "chat-0").length).toBe(200);
    expect(rows.filter((row) => row.channelId === "chat-open").length).toBe(250);
    expect(await isChatChannelHistoryCapped(username, "chat-0")).toBe(true);
    expect(await isChatChannelHistoryCapped(username, "chat-open")).toBe(false);
    // The quiet channel's newest messages are the ones kept.
    expect(rows.some((row) => row.body === "quiet 249")).toBe(true);
    expect(rows.some((row) => row.body === "quiet 0")).toBe(false);

    // Opening the quiet channel later reads the rest of its history.
    await markItemOpened(username, "chat", "chat-0");
    await catchUpMissingChatHistory(username);
    const after = await listCachedChatMessages(username);
    expect(after.filter((row) => row.channelId === "chat-0").length).toBe(250);
  }, 60_000);

  it("pages a whole history above maxObjectsInGet", async () => {
    seedChannels(1, 0);
    for (let i = 0; i < 1200; i += 1) {
      server.seedRecord("ChatMessage", message("chat-0", `m ${i}`) as never);
    }

    await syncMeetChatInbound(username);

    expect((await listCachedChatMessages(username)).length).toBe(1200);
    // The snapshot, then three windows of at most 500.
    expect(server.requestCount).toBe(4);
  }, 60_000);

  it("a delete between two windows does not hide an older message", async () => {
    seedChannels(1, 0);
    const ids: string[] = [];
    for (let i = 0; i < 1200; i += 1) {
      const row = message("chat-0", `m ${i}`);
      ids.push(row.id);
      server.seedRecord("ChatMessage", row as never);
    }
    let queries = 0;
    server.beforeRequest = (calls) => {
      if (!calls.some(([name]) => name === "ChatMessage/query")) return;
      queries += 1;
      if (queries === 2) server.remoteDestroyRecord("ChatMessage", ids[1100]);
    };

    await syncMeetChatInbound(username);

    const cached = new Set((await listCachedChatMessages(username)).map((row) => row.id));
    const expected = ids.filter((id) => id !== ids[1100]);
    expect(expected.filter((id) => !cached.has(id))).toEqual([]);
    // Deleting an id already read moves no older position: no restart.
    expect(server.requestCount).toBe(4);
  }, 60_000);

  it("a message posted between two windows does not restart the walk", async () => {
    seedChannels(1, 0);
    const ids: string[] = [];
    for (let i = 0; i < 1200; i += 1) {
      const row = message("chat-0", `m ${i}`);
      ids.push(row.id);
      server.seedRecord("ChatMessage", row as never);
    }
    const added = message("chat-0", "late");
    let queries = 0;
    server.beforeRequest = (calls) => {
      if (!calls.some(([name]) => name === "ChatMessage/query")) return;
      queries += 1;
      if (queries === 2) server.seedRecord("ChatMessage", added as never);
    };

    await syncMeetChatInbound(username);

    const cached = new Set((await listCachedChatMessages(username)).map((row) => row.id));
    expect(ids.filter((id) => !cached.has(id))).toEqual([]);
    expect(server.requestCount).toBe(4);
  }, 60_000);

  it("a delete of a newer message does not end the walk early", async () => {
    seedChannels(1, 0);
    const ids: string[] = [];
    for (let i = 0; i < 1000; i += 1) {
      const row = message("chat-0", `m ${i}`);
      ids.push(row.id);
      server.seedRecord("ChatMessage", row as never);
    }
    let queries = 0;
    server.beforeRequest = (calls) => {
      if (!calls.some(([name]) => name === "ChatMessage/query")) return;
      queries += 1;
      if (queries === 2) server.remoteDestroyRecord("ChatMessage", ids[999]);
    };

    await syncMeetChatInbound(username);

    const cached = new Set((await listCachedChatMessages(username)).map((row) => row.id));
    expect(ids.slice(0, 999).filter((id) => !cached.has(id))).toEqual([]);
  }, 60_000);

  it("keeps paging when a later window collapses to the overlap id", async () => {
    seedChannels(1, 0);
    const ids: string[] = [];
    for (let i = 0; i < 1000; i += 1) {
      const row = message("chat-0", `m ${i}`);
      ids.push(row.id);
      server.seedRecord("ChatMessage", row as never);
    }
    let queries = 0;
    server.beforeRequest = (calls) => {
      if (!calls.some(([name]) => name === "ChatMessage/query")) return;
      queries += 1;
      if (queries !== 2) return;
      for (let i = 0; i <= 498; i += 1) server.remoteDestroyRecord("ChatMessage", ids[i]);
      for (let i = 501; i < 1000; i += 1) server.remoteDestroyRecord("ChatMessage", ids[i]);
    };

    await syncMeetChatInbound(username);

    const cached = new Set((await listCachedChatMessages(username)).map((row) => row.id));
    expect(cached.has(ids[499])).toBe(true);
    expect(cached.has(ids[500])).toBe(true);
  }, 60_000);

  it("confirms a mesh preview the server has, in the same request", async () => {
    const [id] = seedChannels(1, 0);
    await syncMeetChatInbound(username);
    const preview = message(id!, "from the mesh");
    await createChatMessageIfAbsent(
      username,
      {
        id: preview.id,
        channelId: id!,
        authorId: "bob",
        authorName: "Bob",
        body: preview.body,
        createdAt: preview.createdAt,
      } as never,
      unconfirmedStampNow(),
    );
    // On the server before the cursor, so the round's delta does not name it.
    server.seedRecord("ChatMessage", preview as never);
    resetCounts();

    await syncChatChannelMessages(username, id!);

    expect(server.requestCount).toBe(1);
    expect(await bodies()).toContain("from the mesh");
    expect(await listUnconfirmedChatMessageIds(username, id!)).toEqual([]);
  });

  it("drops a mesh preview the server does not have once a later pull is complete", async () => {
    const [id] = seedChannels(1, 0);
    await syncMeetChatInbound(username);
    await createChatMessageIfAbsent(
      username,
      {
        id: messageId(),
        channelId: id!,
        authorId: "mallory",
        authorName: "Mallory",
        body: "forged",
        createdAt: new Date().toISOString(),
      } as never,
      unconfirmedStampNow() - 1_000,
    );

    await syncChatChannelMessages(username, id!);

    expect(await bodies()).not.toContain("forged");
  });

  describe("the channel list pages through ChatChannel/query (#3134)", () => {
    function channelQueries(): Array<{ position: number; limit: number }> {
      return server.methodCalls
        .filter(([name]) => name === "ChatChannel/query")
        .map(([, args]) => ({ position: args.position as number, limit: args.limit as number }));
    }

    it("a first visit reads one page per request and stores each page as it arrives", async () => {
      seedChannels(250, 0);
      const cachedBeforePage: number[] = [];
      server.beforeRequest = (calls) => {
        const query = calls.find(([name]) => name === "ChatChannel/query");
        if (query) {
          void listCachedChatChannels(username).then((rows) => cachedBeforePage.push(rows.length));
        }
      };

      await syncMeetChatInbound(username);

      expect(channelQueries()).toEqual([
        { position: 0, limit: 100 },
        { position: 100, limit: 100 },
        { position: 200, limit: 100 },
      ]);
      // Never a get-all: every channel get follows a page by reference.
      const gets = server.methodCalls.filter(([name]) => name === "ChatChannel/get");
      expect(gets.every(([, args]) => args.ids === undefined && "#ids" in args)).toBe(true);
      expect((await listCachedChatChannels(username)).length).toBe(250);
      await vi.waitFor(() => expect(cachedBeforePage).toHaveLength(3));
      expect(cachedBeforePage[1]).toBeGreaterThanOrEqual(100);
      expect(await readMeetChatCursor(username)).toEqual({
        ChatChannel: server.state,
        ChatMessage: server.state,
      });
    });

    it("the sidebar hears about each page before the next one is read", async () => {
      seedChannels(250, 0);
      const seen: number[] = [];

      await syncMeetChatInbound(username, {
        onChannels: async () => {
          seen.push((await listCachedChatChannels(username)).length);
        },
      });

      // After page 1, after page 2, then once with the whole list before any history.
      expect(seen).toEqual([100, 200, 250]);
    });

    it("up to one page of channels costs no extra request", async () => {
      seedChannels(100, 1);

      await syncMeetChatInbound(username);

      expect(channelQueries()).toEqual([{ position: 0, limit: 100 }]);
      // The snapshot (first page + message state), then the histories (16 channels per request).
      expect(server.requestCount).toBe(1 + Math.ceil(100 / 16));
    });

    it("lists again from the first page when the listing moves between pages", async () => {
      seedChannels(150, 0);
      let moved = false;
      server.beforeRequest = (calls) => {
        const query = calls.find(([name]) => name === "ChatChannel/query");
        if (!moved && query && (query[1].position as number) === 100) {
          moved = true;
          // Sorts first: every later page would shift by one.
          server.remoteUpsertRecord("ChatChannel", {
            ...channel("chat-new"),
            name: "aaa",
          } as never);
        }
      };

      await syncMeetChatInbound(username);

      expect(channelQueries().map((page) => page.position)).toEqual([0, 100, 0, 100]);
      expect((await listCachedChatChannels(username)).length).toBe(151);
    });

    it("a channel removed while the list is paged leaves the cache", async () => {
      seedChannels(150, 0);
      let moved = false;
      server.beforeRequest = (calls) => {
        const query = calls.find(([name]) => name === "ChatChannel/query");
        if (!moved && query && (query[1].position as number) === 100) {
          moved = true;
          // Listed by the first walk's first page, gone before the second walk.
          server.records.get("ChatChannel")!.delete("chat-0");
        }
      };

      await syncMeetChatInbound(username);

      const cached = (await listCachedChatChannels(username)).map((row) => row.id);
      expect(cached).toHaveLength(149);
      expect(cached).not.toContain("chat-0");
    });

    it("a snapshot drops a cached channel that no page lists", async () => {
      seedChannels(3, 0);
      await syncMeetChatInbound(username);

      // Gone without a change-log entry: only a full listing can tell.
      server.records.get("ChatChannel")!.delete("chat-1");
      await writeMeetChatSyncToken(username, MEET_CHAT_JMAP_STATE_SCOPES.ChatChannel, "pruned");
      const result = await syncMeetChatInbound(username);

      expect(result.usedFullResync).toBe(true);
      expect((await listCachedChatChannels(username)).map((row) => row.id).sort()).toEqual([
        "chat-0",
        "chat-2",
      ]);
    });
  });
});
