import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { offlineAccountKeyFromUsername, offlineDbForAccount } from "@/lib/offline/core/offline-db";
import {
  meetChatChannelsTable,
  meetChatMessagesTable,
} from "@/lib/offline/meet-chat/meet-chat-schema";
import {
  getCachedChatMessage,
  upsertChatChannelInCache,
  writeMeetChatSyncToken,
} from "@/lib/offline/meet-chat/meet-chat-offline-store";
import { syncChatChannelMessages } from "@/lib/offline/meet-chat/meet-chat-inbound-sync";
import { ingestRemoteChatMessage } from "@/lib/offline/meet-chat/meet-chat-jmap-inbound";
import {
  resetUnconfirmedFallbackForTests,
  UNCONFIRMED_FALLBACK_MS,
} from "@/lib/offline/meet-chat/meet-chat-unconfirmed-fallback";
import { applyMeetMeshFanoutEvent } from "@/meet-core/src/meet-mesh-sot";
import type { ChatMessage, MeetChannel } from "@/lib/models/meet-types";
import type { PresenceMeetFanoutEvent } from "@/presence-core/src/presence-types";

vi.mock("@/lib/api/wgw/meet-chat", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api/wgw/meet-chat")>();
  return { ...actual, listChatMessages: vi.fn(), listChatMessageChanges: vi.fn() };
});

import {
  listChatMessageChanges,
  listChatMessages,
  type WgwChatChannel,
  type WgwChatMessage,
} from "@/lib/api/wgw/meet-chat";

const username = "alice";
const CH = "chat-general";
const ID_REAL = "01A0000000AAAAAAAAAAAAAAAA";
const ID_NEW = "01A0000000BBBBBBBBBBBBBBBB";
const ID_NEW2 = "01A0000000CCCCCCCCCCCCCCCC";

const acl = {
  channels: [
    {
      id: CH,
      name: "general",
      kind: "channel" as const,
      scope: "personal" as const,
      shareWith: { bob: { mayRead: true }, carol: { mayRead: true } },
    } satisfies MeetChannel,
  ],
};
const known = new Set([CH]);

function wireChannel(): WgwChatChannel {
  return {
    id: CH,
    name: CH,
    kind: "channel",
    scope: "personal",
    groupSlug: null,
    isSharee: false,
    myRights: { mayReadItems: true },
  } as unknown as WgwChatChannel;
}

function wireMessage(id: string, body = "from server"): WgwChatMessage {
  return {
    id,
    channelId: CH,
    authorId: "bob",
    authorName: "Bob",
    body,
    createdAt: new Date().toISOString(),
    reactions: [],
    mentions: [],
    attachments: [],
    files: [],
    previews: [],
  } as WgwChatMessage;
}

function preview(
  id: string,
  body = "preview",
  sender = "bob",
  author = sender,
): PresenceMeetFanoutEvent {
  return {
    kind: "channel-message",
    senderUsername: sender,
    message: {
      id,
      channelId: CH,
      authorId: author,
      authorName: author,
      body,
      createdAt: 1_700_000_000_000,
      parentId: null,
    },
  };
}

function apply(event: PresenceMeetFanoutEvent) {
  return applyMeetMeshFanoutEvent({ username, event, knownChannelIds: known, acl });
}

async function row(id: string) {
  const db = offlineDbForAccount(offlineAccountKeyFromUsername(username));
  return meetChatMessagesTable(db).get(id);
}

function changes(over: Partial<Awaited<ReturnType<typeof listChatMessageChanges>>> = {}) {
  return {
    oldState: "s0",
    newState: "s1",
    created: [],
    updated: [],
    destroyed: [],
    hasMoreChanges: false,
    ...over,
  };
}

describe("unconfirmed mesh previews (spec 5.3.1)", () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    resetUnconfirmedFallbackForTests();
    const db = offlineDbForAccount(offlineAccountKeyFromUsername(username));
    await db.outbox.clear();
    await db.meta.clear();
    await meetChatChannelsTable(db).clear();
    await meetChatMessagesTable(db).clear();
    await upsertChatChannelInCache(username, wireChannel());
    await db.meta.put({ key: `meet-chat:backfill:${CH}`, value: "done" });
    await writeMeetChatSyncToken(username, CH, "s0");
    vi.mocked(listChatMessages).mockResolvedValue({ list: [], nextCursor: null });
    vi.mocked(listChatMessageChanges).mockResolvedValue(changes());
  });

  afterEach(() => {
    vi.useRealTimers();
    resetUnconfirmedFallbackForTests();
  });

  it("a preview creates a row flagged unconfirmed (and the UI reads it like any message)", async () => {
    expect(await apply(preview(ID_NEW))).toBe("applied");
    expect((await row(ID_NEW))?.unconfirmed).toBeTypeOf("number");
    expect((await getCachedChatMessage(username, ID_NEW))?.body).toBe("preview");
  });

  it("a pull that lists the id as created clears the flag with the server's row", async () => {
    await apply(preview(ID_NEW));
    vi.mocked(listChatMessageChanges).mockResolvedValue(changes({ created: [ID_NEW] }));
    vi.mocked(listChatMessages).mockResolvedValue({
      list: [wireMessage(ID_NEW, "server body")],
      nextCursor: null,
    });
    await syncChatChannelMessages(username, CH);
    expect((await row(ID_NEW))?.unconfirmed).toBeUndefined();
    expect((await getCachedChatMessage(username, ID_NEW))?.body).toBe("server body");
  });

  it("a pull that listed the id as updated also confirms it", async () => {
    await apply(preview(ID_NEW));
    vi.mocked(listChatMessageChanges).mockResolvedValue(changes({ updated: [ID_NEW] }));
    vi.mocked(listChatMessages).mockResolvedValue({
      list: [wireMessage(ID_NEW, "edited")],
      nextCursor: null,
    });
    await syncChatChannelMessages(username, CH);
    expect((await row(ID_NEW))?.unconfirmed).toBeUndefined();
  });

  it("a completed pull that started after the preview and does not list the id drops it", async () => {
    await apply(preview(ID_NEW));
    await new Promise((resolve) => setTimeout(resolve, 5));
    const result = await syncChatChannelMessages(username, CH);
    expect(await row(ID_NEW)).toBeUndefined();
    expect(result.changed).toBe(true);
  });

  it("a pull that started before the preview keeps it", async () => {
    vi.mocked(listChatMessageChanges).mockImplementation(async () => {
      await apply(preview(ID_NEW)); // lands while the pull is in flight
      return changes();
    });
    await syncChatChannelMessages(username, CH);
    expect((await row(ID_NEW))?.unconfirmed).toBeTypeOf("number");
  });

  it("a pull that stopped at the page cap gives no verdict", async () => {
    await apply(preview(ID_NEW));
    await new Promise((resolve) => setTimeout(resolve, 5));
    vi.mocked(listChatMessageChanges).mockResolvedValue(
      changes({ hasMoreChanges: true, newState: "more" }),
    );
    await syncChatChannelMessages(username, CH);
    expect((await row(ID_NEW))?.unconfirmed).toBeTypeOf("number");
  });

  it("a failed pull gives no verdict", async () => {
    await apply(preview(ID_NEW));
    await new Promise((resolve) => setTimeout(resolve, 5));
    vi.mocked(listChatMessageChanges).mockRejectedValue(new Error("503"));
    await expect(syncChatChannelMessages(username, CH)).rejects.toThrow();
    expect((await row(ID_NEW))?.unconfirmed).toBeTypeOf("number");
  });

  it("a pull that lists the id only as destroyed drops it", async () => {
    await apply(preview(ID_NEW));
    vi.mocked(listChatMessageChanges).mockResolvedValue(changes({ destroyed: [ID_NEW] }));
    await syncChatChannelMessages(username, CH);
    expect(await row(ID_NEW)).toBeUndefined();
  });

  it("keeps a preview whose id the list since the cursor still has (server has it, /changes missed it)", async () => {
    await apply(preview(ID_NEW));
    const db = offlineDbForAccount(offlineAccountKeyFromUsername(username));
    await db.meta.put({ key: `meet-chat:cursor:${CH}`, value: ID_REAL });
    await new Promise((resolve) => setTimeout(resolve, 5));
    vi.mocked(listChatMessages).mockResolvedValue({
      list: [wireMessage(ID_NEW, "server body")],
      nextCursor: null,
    });
    await syncChatChannelMessages(username, CH);
    expect((await row(ID_NEW))?.unconfirmed).toBeUndefined();
    expect((await getCachedChatMessage(username, ID_NEW))?.body).toBe("server body");
  });

  it("pull confirms first, then the preview arrives, then a pull without the id: row stays, unflagged and unchanged", async () => {
    // The writer sends preview and check-now together; the receiver's pull can win.
    vi.mocked(listChatMessageChanges).mockResolvedValue(changes({ created: [ID_NEW] }));
    vi.mocked(listChatMessages).mockResolvedValue({
      list: [wireMessage(ID_NEW, "server body")],
      nextCursor: null,
    });
    await syncChatChannelMessages(username, CH);
    const before = await row(ID_NEW);

    expect(await apply(preview(ID_NEW, "late preview"))).toBe("dropped");
    expect(await row(ID_NEW)).toEqual(before);
    expect((await row(ID_NEW))?.unconfirmed).toBeUndefined();

    await new Promise((resolve) => setTimeout(resolve, 5));
    vi.mocked(listChatMessageChanges).mockResolvedValue(
      changes({ oldState: "s1", newState: "s2" }),
    );
    await syncChatChannelMessages(username, CH);
    expect((await getCachedChatMessage(username, ID_NEW))?.body).toBe("server body");
    expect((await row(ID_NEW))?.unconfirmed).toBeUndefined();
  });

  it("a second preview for an unconfirmed id changes nothing (no overwrite, no reply bump)", async () => {
    await apply(preview(ID_NEW, "first"));
    const first = await row(ID_NEW);
    expect(await apply(preview(ID_NEW, "second"))).toBe("dropped");
    expect(await row(ID_NEW)).toEqual(first);
  });

  it("a server write over an unconfirmed row confirms it (any ingest)", async () => {
    await apply(preview(ID_NEW));
    await ingestRemoteChatMessage(username, {
      ...(await getCachedChatMessage(username, ID_NEW))!,
      body: "from poll",
    });
    expect((await row(ID_NEW))?.unconfirmed).toBeUndefined();
  });

  it("a peer's patch keeps the unconfirmed mark: a hint confirms nothing", async () => {
    await apply(preview(ID_NEW));
    const result = await apply({
      kind: "channel-message-patch",
      senderUsername: "bob",
      id: ID_NEW,
      channel: CH,
      body: "edited",
      editedAt: 1,
    });
    expect(result).toBe("applied");
    expect((await row(ID_NEW))?.unconfirmed).toBeTypeOf("number");
  });

  it("a forged reply to a forged parent keeps the parent unconfirmed, and one pull drops both", async () => {
    await apply(preview(ID_NEW, "forged parent"));
    const reply = preview(ID_NEW2, "forged reply");
    if (reply.kind === "channel-message") reply.message.parentId = ID_NEW;
    expect(await apply(reply)).toBe("applied");
    expect((await row(ID_NEW))?.unconfirmed).toBeTypeOf("number");
    expect((await getCachedChatMessage(username, ID_NEW))?.replyCount).toBe(1);
    await new Promise((resolve) => setTimeout(resolve, 5));
    await syncChatChannelMessages(username, CH);
    expect(await row(ID_NEW)).toBeUndefined();
    expect(await row(ID_NEW2)).toBeUndefined();
  });

  it("a burst of previews causes one fallback pull for the channel", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    for (const id of [ID_NEW, ID_NEW2, "01A0000000DDDDDDDDDDDDDDDD"]) await apply(preview(id));
    expect(listChatMessageChanges).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(UNCONFIRMED_FALLBACK_MS + 1);
    await vi.waitFor(() => expect(listChatMessageChanges).toHaveBeenCalledTimes(1), {
      interval: 1,
    });
  });

  it("no fallback pull when a pull already judged the rows", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    await apply(preview(ID_NEW));
    vi.mocked(listChatMessageChanges).mockResolvedValue(changes({ destroyed: [ID_NEW] }));
    await syncChatChannelMessages(username, CH);
    vi.mocked(listChatMessageChanges).mockClear();
    await vi.advanceTimersByTimeAsync(UNCONFIRMED_FALLBACK_MS + 1);
    await new Promise((resolve) => setImmediate(resolve));
    expect(listChatMessageChanges).not.toHaveBeenCalled();
  });
});

describe("author and channel checks on peer hints", () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    resetUnconfirmedFallbackForTests();
    const db = offlineDbForAccount(offlineAccountKeyFromUsername(username));
    await db.outbox.clear();
    await db.meta.clear();
    await meetChatChannelsTable(db).clear();
    await meetChatMessagesTable(db).clear();
    await ingestRemoteChatMessage(username, {
      id: ID_REAL,
      channelId: CH,
      authorId: "bob",
      authorName: "Bob",
      body: "bob's",
      createdAt: 1_700_000_000_000,
      reactions: [],
      mentions: [],
      previews: [],
      parentId: null,
      threadId: null,
      replyCount: 0,
    } satisfies ChatMessage);
  });

  afterEach(() => resetUnconfirmedFallbackForTests());

  it("drops a preview whose author is not the signaling sender", async () => {
    expect(await apply(preview(ID_NEW, "x", "carol", "bob"))).toBe("dropped");
    expect(await row(ID_NEW)).toBeUndefined();
  });

  it("does not let another member overwrite an existing message by id (author mismatch)", async () => {
    expect(await apply(preview(ID_REAL, "forged", "carol"))).toBe("dropped");
    expect((await getCachedChatMessage(username, ID_REAL))?.body).toBe("bob's");
  });

  it("drops a patch or destroy from a member who is not the author", async () => {
    const patch = await apply({
      kind: "channel-message-patch",
      senderUsername: "carol",
      id: ID_REAL,
      channel: CH,
      body: "hijack",
      editedAt: 1,
    });
    const destroy = await apply({
      kind: "channel-message-destroy",
      senderUsername: "carol",
      id: ID_REAL,
      channel: CH,
    });
    expect([patch, destroy]).toEqual(["dropped", "dropped"]);
    expect((await getCachedChatMessage(username, ID_REAL))?.body).toBe("bob's");
  });

  it("drops a patch addressed through another channel the sender is on", async () => {
    const other: MeetChannel = { ...acl.channels[0]!, id: "chat-other" };
    const result = await applyMeetMeshFanoutEvent({
      username,
      knownChannelIds: new Set([CH, "chat-other"]),
      acl: { channels: [...acl.channels, other] },
      event: {
        kind: "channel-message-patch",
        senderUsername: "bob",
        id: ID_REAL,
        channel: "chat-other",
        body: "wrong channel",
        editedAt: 1,
      },
    });
    expect(result).toBe("dropped");
    expect((await getCachedChatMessage(username, ID_REAL))?.body).toBe("bob's");
  });

  it("drops a reaction whose message belongs to another channel", async () => {
    const other: MeetChannel = { ...acl.channels[0]!, id: "chat-other" };
    const result = await applyMeetMeshFanoutEvent({
      username,
      knownChannelIds: new Set([CH, "chat-other"]),
      acl: { channels: [...acl.channels, other] },
      event: {
        kind: "channel-reaction",
        senderUsername: "bob",
        messageId: ID_REAL,
        channel: "chat-other",
        emoji: "👍",
        on: true,
      },
    });
    expect(result).toBe("dropped");
    expect((await getCachedChatMessage(username, ID_REAL))?.reactions).toEqual([]);
  });

  it("still applies a reaction in the message's own channel", async () => {
    const result = await apply({
      kind: "channel-reaction",
      senderUsername: "carol",
      messageId: ID_REAL,
      channel: CH,
      emoji: "👍",
      on: true,
    });
    expect(result).toBe("applied");
    expect((await getCachedChatMessage(username, ID_REAL))?.reactions).toEqual([
      { emoji: "👍", authors: ["carol"] },
    ]);
  });
});
