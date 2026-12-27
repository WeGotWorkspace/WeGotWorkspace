import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError, ServerUnavailableError } from "@/lib/api/api-error";
import type { ChatMessage } from "@/lib/models/meet-types";
import { offlineAccountKeyFromUsername, offlineDbForAccount } from "@/lib/offline/core/offline-db";
import {
  meetChatChannelsTable,
  meetChatMessagesTable,
} from "@/lib/offline/meet-chat/meet-chat-schema";
import { isChatMessageUlid } from "@/lib/offline/meet-chat/chat-ulid";
import {
  getCachedChatMessage,
  listCachedChatChannels,
  listCachedChatMessages,
  listMeetChatOutbox,
  listPendingChatMessageIds,
  upsertChatChannelInCache,
  upsertChatMessageInCache,
  type MeetChatReadMarkerOutboxPayload,
  type MeetChatSendOutboxPayload,
} from "@/lib/offline/meet-chat/meet-chat-offline-store";
import { MEET_CHAT_CAUGHT_UP_READ_UID } from "@/lib/offline/meet-chat/meet-chat-read-marker";
import { READ_MARKER_COALESCE_MS } from "@/lib/offline/meet-chat/meet-chat-read-marker-coalescer";
import {
  createHybridMeetChatOperations,
  getMeetChatSyncRunner,
} from "@/lib/offline/meet-chat/meet-chat-hybrid-operations";

const username = "alice";
const author = { id: "alice", displayName: "Alice" };

vi.mock("@/lib/offline/core/browser-online", () => ({
  readBrowserOnline: vi.fn(() => true),
  getConnectivitySnapshot: vi.fn(() => true),
  subscribeBrowserOnline: vi.fn(() => () => undefined),
  isServerUnreachableError: vi.fn((error: unknown) => {
    if (error instanceof ServerUnavailableError) return true;
    if (error instanceof TypeError) {
      return error.message.toLowerCase().includes("network");
    }
    return false;
  }),
}));

vi.mock("@/lib/api/wgw/meet-chat", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api/wgw/meet-chat")>();
  return {
    ...actual,
    sendChatMessage: vi.fn(),
    patchChatMessage: vi.fn(),
    deleteChatMessage: vi.fn(),
    toggleChatReaction: vi.fn(),
    createChatChannel: vi.fn(),
    patchChatChannel: vi.fn(),
    deleteChatChannel: vi.fn(),
    putChatReadMarker: vi.fn(),
    openChatDm: vi.fn(),
  };
});

vi.mock("@/lib/page-exit", () => ({ pageIsExiting: vi.fn(() => false) }));
vi.mock("@/lib/offline/meet-chat/meet-chat-exit-deletes", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/offline/meet-chat/meet-chat-exit-deletes")>()),
  rememberExitChatDelete: vi.fn(),
}));

vi.mock("@/lib/api/wgw/calendar", () => ({
  searchCollectionSharePrincipals: vi.fn(async () => [
    { id: "bob", displayName: "Bob", principalType: "user" },
  ]),
}));

import {
  MeetChatRequestError,
  deleteChatChannel,
  deleteChatMessage,
  openChatDm,
  patchChatChannel,
  patchChatMessage,
  putChatReadMarker,
  sendChatMessage,
  toggleChatReaction,
  type WgwChatChannel,
  type WgwChatMessage,
} from "@/lib/api/wgw/meet-chat";
import { searchCollectionSharePrincipals } from "@/lib/api/wgw/calendar";
import { readBrowserOnline } from "@/lib/offline/core/browser-online";
import { rememberExitChatDelete } from "@/lib/offline/meet-chat/meet-chat-exit-deletes";
import { pageIsExiting } from "@/lib/page-exit";

function wireMessage(
  overrides: Partial<WgwChatMessage> & Pick<WgwChatMessage, "id">,
): WgwChatMessage {
  return {
    channelId: "chat-general",
    authorId: author.id,
    authorName: author.displayName,
    body: "hello",
    createdAt: new Date().toISOString(),
    reactions: [],
    mentions: [],
    attachments: [],
    files: [],
    previews: [],
    ...overrides,
  };
}

function cachedMessage(id: string, body = "cached", channelId = "chat-general"): ChatMessage {
  return {
    id,
    channelId,
    authorId: author.id,
    authorName: author.displayName,
    body,
    createdAt: Date.now(),
    reactions: [],
    mentions: [],
    previews: [],
    parentId: null,
    threadId: null,
  };
}

describe("createHybridMeetChatOperations", () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    vi.mocked(readBrowserOnline).mockReturnValue(true);
    const db = offlineDbForAccount(offlineAccountKeyFromUsername(username));
    await db.outbox.clear();
    await db.meta.clear();
    await meetChatChannelsTable(db).clear();
    await meetChatMessagesTable(db).clear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("sends online with a client ULID and caches the saved message", async () => {
    vi.mocked(sendChatMessage).mockImplementation(async (_channelId, body) =>
      wireMessage({ id: body.id, body: body.body }),
    );

    const operations = createHybridMeetChatOperations(username, author);
    const saved = await operations.sendMessage!("chat-general", "hello world");

    expect(isChatMessageUlid(saved.id)).toBe(true);
    expect(sendChatMessage).toHaveBeenCalledWith(
      "chat-general",
      expect.objectContaining({ id: saved.id, body: "hello world" }),
    );
    expect(await listPendingChatMessageIds(username)).toEqual([]);
    expect((await getCachedChatMessage(username, saved.id))?.body).toBe("hello world");
    expect(await listMeetChatOutbox(username)).toHaveLength(0);
  });

  it("mints a client ULID the caller can hand to the room echo", async () => {
    const operations = createHybridMeetChatOperations(username, author);

    const id = operations.newMessageId!();

    expect(isChatMessageUlid(id)).toBe(true);
    expect(operations.newMessageId!()).not.toBe(id);
  });

  it("sends with the client ULID the caller already echoed", async () => {
    vi.mocked(sendChatMessage).mockImplementation(async (_channelId, body) =>
      wireMessage({ id: body.id, body: body.body }),
    );
    const operations = createHybridMeetChatOperations(username, author);
    const id = operations.newMessageId!();

    const saved = await operations.sendMessage!("chat-general", "hello world", { messageId: id });

    expect(saved.id).toBe(id);
    expect(sendChatMessage).toHaveBeenCalledWith(
      "chat-general",
      expect.objectContaining({ id, body: "hello world" }),
    );
  });

  describe("mentions (#2247)", () => {
    const mentions = [{ id: "sam", displayName: "Sam de Vries" }];

    beforeEach(() => {
      vi.mocked(sendChatMessage).mockImplementation(async (_channelId, body) =>
        wireMessage({ id: body.id, body: body.body }),
      );
    });

    it("sends the mention list with a channel message", async () => {
      const operations = createHybridMeetChatOperations(username, author);

      await operations.sendMessage!("chat-general", "hi @Sam", { mentions });

      expect(sendChatMessage).toHaveBeenCalledWith(
        "chat-general",
        expect.objectContaining({ body: "hi @Sam", mentions }),
      );
    });

    it("sends the mention list with a thread reply", async () => {
      const operations = createHybridMeetChatOperations(username, author);
      const parent = await operations.sendMessage!("chat-general", "question");

      await operations.reply!(parent.id, "@Sam see above", { mentions });

      expect(sendChatMessage).toHaveBeenLastCalledWith(
        "chat-general",
        expect.objectContaining({ parentId: parent.id, mentions }),
      );
    });

    it("leaves the mention list out when nobody is mentioned", async () => {
      const operations = createHybridMeetChatOperations(username, author);

      await operations.sendMessage!("chat-general", "plain", { mentions: [] });

      expect(vi.mocked(sendChatMessage).mock.calls[0]?.[1]).not.toHaveProperty("mentions");
    });

    it("keeps the mention list on a send queued offline", async () => {
      vi.mocked(readBrowserOnline).mockReturnValue(false);
      const operations = createHybridMeetChatOperations(username, author);

      const optimistic = await operations.sendMessage!("chat-general", "hi @Sam", { mentions });

      expect(optimistic.mentions).toEqual(mentions);
      const [row] = await listMeetChatOutbox(username);
      expect((JSON.parse(row!.payload) as MeetChatSendOutboxPayload).mentions).toEqual(mentions);
    });
  });

  describe("images", () => {
    const image = {
      nodeId: "fn-0000000000000000000000000000000a",
      name: "a.png",
      type: "image/png" as const,
      size: 3,
    };

    beforeEach(() => {
      vi.mocked(sendChatMessage).mockImplementation(async (_channelId, body) =>
        wireMessage({ id: body.id, body: body.body, attachments: [image] }),
      );
    });

    it("sends only node ids and keeps the saved attachments", async () => {
      const operations = createHybridMeetChatOperations(username, author);

      const saved = await operations.sendMessage!("chat-general", "", { attachments: [image] });

      expect(sendChatMessage).toHaveBeenCalledWith(
        "chat-general",
        expect.objectContaining({
          body: "",
          attachments: [{ nodeId: image.nodeId, name: image.name }],
        }),
      );
      expect(saved.attachments).toEqual([image]);
    });

    it("keeps the attachments on a send queued offline", async () => {
      vi.mocked(readBrowserOnline).mockReturnValue(false);
      const operations = createHybridMeetChatOperations(username, author);

      const optimistic = await operations.sendMessage!("chat-general", "caption", {
        attachments: [image],
      });

      expect(optimistic.attachments).toEqual([image]);
      const [row] = await listMeetChatOutbox(username);
      expect((JSON.parse(row!.payload) as MeetChatSendOutboxPayload).attachments).toEqual([image]);
    });
  });

  it("queues sends offline as pending Dexie rows plus a send outbox op", async () => {
    vi.mocked(readBrowserOnline).mockReturnValue(false);

    const operations = createHybridMeetChatOperations(username, author);
    const optimistic = await operations.sendMessage!("chat-general", "offline hello");

    expect(isChatMessageUlid(optimistic.id)).toBe(true);
    expect(sendChatMessage).not.toHaveBeenCalled();
    expect(await listPendingChatMessageIds(username)).toEqual([optimistic.id]);

    const outbox = await listMeetChatOutbox(username);
    expect(outbox).toHaveLength(1);
    expect(outbox[0]?.op).toBe("send");
    const payload = JSON.parse(outbox[0]!.payload) as MeetChatSendOutboxPayload;
    expect(payload).toEqual({
      messageId: optimistic.id,
      channelId: "chat-general",
      body: "offline hello",
      parentId: null,
    });
  });

  it("queues sends when the live API fails with a network error", async () => {
    vi.mocked(sendChatMessage).mockRejectedValue(new TypeError("network request failed"));

    const operations = createHybridMeetChatOperations(username, author);
    const optimistic = await operations.sendMessage!("chat-general", "queued after error");

    expect(sendChatMessage).toHaveBeenCalledOnce();
    expect(await listPendingChatMessageIds(username)).toEqual([optimistic.id]);
    expect((await listMeetChatOutbox(username)).map((row) => row.op)).toEqual(["send"]);
  });

  it("rethrows a network error for a send with files and writes no outbox row", async () => {
    vi.mocked(sendChatMessage).mockRejectedValue(new TypeError("network request failed"));
    const operations = createHybridMeetChatOperations(username, author);

    await expect(
      operations.sendMessage!("chat-general", "see this", {
        files: [{ nodeId: "fn-0000000000000000000000000000000b", name: "Plan.docx", size: 1 }],
      }),
    ).rejects.toThrow();

    expect(await listMeetChatOutbox(username)).toHaveLength(0);
    expect(await listPendingChatMessageIds(username)).toEqual([]);
  });

  it("refuses a send with files while offline and writes no outbox row", async () => {
    vi.mocked(readBrowserOnline).mockReturnValue(false);
    const operations = createHybridMeetChatOperations(username, author);

    await expect(
      operations.sendMessage!("chat-general", "", {
        files: [{ nodeId: "fn-0000000000000000000000000000000b", name: "Plan.docx", size: 1 }],
      }),
    ).rejects.toThrow();

    expect(await listMeetChatOutbox(username)).toHaveLength(0);
  });

  it("throws instead of queueing on auth errors", async () => {
    vi.mocked(sendChatMessage).mockRejectedValue(new MeetChatRequestError("forbidden", 403));

    const operations = createHybridMeetChatOperations(username, author);
    await expect(operations.sendMessage!("chat-general", "nope")).rejects.toMatchObject({
      status: 403,
    });
    expect(await listMeetChatOutbox(username)).toHaveLength(0);
  });

  it("merges an offline edit into the queued send for the same ULID", async () => {
    vi.mocked(readBrowserOnline).mockReturnValue(false);

    const operations = createHybridMeetChatOperations(username, author);
    const optimistic = await operations.sendMessage!("chat-general", "first draft");
    const edited = await operations.editMessage!(optimistic.id, "second draft");

    expect(edited.body).toBe("second draft");
    const outbox = await listMeetChatOutbox(username);
    expect(outbox).toHaveLength(1);
    expect(outbox[0]?.op).toBe("send");
    expect((JSON.parse(outbox[0]!.payload) as MeetChatSendOutboxPayload).body).toBe("second draft");
  });

  it("cancels a queued send entirely when the message is deleted offline", async () => {
    vi.mocked(readBrowserOnline).mockReturnValue(false);

    const operations = createHybridMeetChatOperations(username, author);
    const optimistic = await operations.sendMessage!("chat-general", "never sent");
    await operations.deleteMessage!(optimistic.id);

    expect(await listMeetChatOutbox(username)).toHaveLength(0);
    expect(await getCachedChatMessage(username, optimistic.id)).toBeUndefined();
  });

  describe("a message whose send is still queued, once back online", () => {
    async function queuedSend() {
      vi.mocked(readBrowserOnline).mockReturnValue(false);
      const operations = createHybridMeetChatOperations(username, author);
      const optimistic = await operations.sendMessage!("chat-general", "not sent yet");
      vi.mocked(readBrowserOnline).mockReturnValue(true);
      return { operations, id: optimistic.id };
    }

    it("deletes it locally: the server never had it, and the queued send is dropped", async () => {
      const { operations, id } = await queuedSend();
      await operations.deleteMessage!(id);

      expect(deleteChatMessage).not.toHaveBeenCalled();
      expect(await listMeetChatOutbox(username)).toHaveLength(0);
      expect(await getCachedChatMessage(username, id)).toBeUndefined();
    });

    it("merges an edit into the queued send instead of patching a message the server lacks", async () => {
      const { operations, id } = await queuedSend();
      const edited = await operations.editMessage!(id, "fixed typo");

      expect(patchChatMessage).not.toHaveBeenCalled();
      expect(edited.syncState).toBe("pending");
      const outbox = await listMeetChatOutbox(username);
      expect(outbox.map((row) => row.op)).toEqual(["send"]);
      expect((JSON.parse(outbox[0]!.payload) as MeetChatSendOutboxPayload).body).toBe("fixed typo");
    });

    it("queues a reaction behind the send instead of dropping the message", async () => {
      const { operations, id } = await queuedSend();
      await operations.react!(id, "👍");

      expect(toggleChatReaction).not.toHaveBeenCalled();
      expect((await listMeetChatOutbox(username)).map((row) => row.op)).toEqual(["send", "react"]);
      expect(await getCachedChatMessage(username, id)).toBeDefined();
    });

    describe("while a flush is sending it", () => {
      // A Web Locks stand-in: one holder at a time, the rest wait in line.
      beforeEach(() => {
        let tail: Promise<unknown> = Promise.resolve();
        vi.stubGlobal("navigator", {
          locks: {
            request: (_name: string, _options: unknown, task: () => Promise<unknown>) => {
              const run = tail.then(() => task());
              tail = run.catch(() => undefined);
              return run;
            },
          },
        });
      });
      afterEach(() => {
        vi.unstubAllGlobals();
      });

      async function flushingSend() {
        const { operations, id } = await queuedSend();
        let finishSend: () => void = () => undefined;
        vi.mocked(sendChatMessage).mockImplementation(
          (_channelId, body) =>
            new Promise<WgwChatMessage>((resolve) => {
              finishSend = () => resolve(wireMessage({ id: body.id, body: "not sent yet" }));
            }),
        );
        const flush = getMeetChatSyncRunner(username).flush();
        await vi.waitFor(() => expect(sendChatMessage).toHaveBeenCalled());
        return { operations, id, flush, finishSend: () => finishSend() };
      }

      it("holds an edit until the send is done, then patches the server's message", async () => {
        const { operations, id, flush, finishSend } = await flushingSend();
        vi.mocked(patchChatMessage).mockResolvedValue(wireMessage({ id, body: "fixed typo" }));

        const edit = operations.editMessage!(id, "fixed typo");
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(patchChatMessage).not.toHaveBeenCalled();

        finishSend();
        await flush;
        await edit;
        expect(patchChatMessage).toHaveBeenCalledWith(id, { body: "fixed typo" });
        expect(await listMeetChatOutbox(username)).toHaveLength(0);
      });

      it("holds a delete until the send is done, then deletes the server's message", async () => {
        const { operations, id, flush, finishSend } = await flushingSend();
        vi.mocked(deleteChatMessage).mockResolvedValue(undefined);

        const removal = operations.deleteMessage!(id);
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(deleteChatMessage).not.toHaveBeenCalled();

        finishSend();
        await flush;
        await removal;
        expect(deleteChatMessage).toHaveBeenCalledWith(id, undefined);
        expect(await listMeetChatOutbox(username)).toHaveLength(0);
      });
    });
  });

  it("tombstones a synced message offline and queues the delete", async () => {
    vi.mocked(readBrowserOnline).mockReturnValue(false);
    const synced = cachedMessage("01ARZ3NDEKTSV4RRFFQ69G5FAV");
    await upsertChatMessageInCache(username, synced, false);

    const operations = createHybridMeetChatOperations(username, author);
    await operations.deleteMessage!(synced.id);

    const row = await getCachedChatMessage(username, synced.id);
    expect(row?.deletedAt).toBeTruthy();
    expect(row?.body).toBe("");
    expect((await listMeetChatOutbox(username)).map((r) => r.op)).toEqual(["delete"]);
  });

  it("on page exit sends the delete before any cache read and remembers it for the next page", async () => {
    const synced = cachedMessage("01ARZ3NDEKTSV4RRFFQ69G5FB0");
    await upsertChatMessageInCache(username, synced, false);
    vi.mocked(pageIsExiting).mockReturnValue(true);
    vi.mocked(deleteChatMessage).mockResolvedValue(undefined);

    const operations = createHybridMeetChatOperations(username, author);
    const removal = operations.deleteMessage!(synced.id);
    // In the same task: a page that is replaced now still sends it.
    expect(deleteChatMessage).toHaveBeenCalledWith(synced.id, undefined);
    expect(rememberExitChatDelete).toHaveBeenCalledWith(username, synced.id);
    await removal;
    vi.mocked(pageIsExiting).mockReturnValue(false);

    expect(deleteChatMessage).toHaveBeenCalledTimes(1);
    expect((await getCachedChatMessage(username, synced.id))?.deletedAt).toBeTruthy();
  });

  it("rethrows a delete that was undone and queues nothing", async () => {
    vi.mocked(readBrowserOnline).mockReturnValue(false);
    const synced = cachedMessage("01ARZ3NDEKTSV4RRFFQ69G5FAX");
    await upsertChatMessageInCache(username, synced, false);
    const controller = new AbortController();
    controller.abort();

    const operations = createHybridMeetChatOperations(username, author);
    await expect(
      operations.deleteMessage!(synced.id, { signal: controller.signal }),
    ).rejects.toMatchObject({ name: "AbortError" });

    expect(await listMeetChatOutbox(username)).toHaveLength(0);
    expect((await getCachedChatMessage(username, synced.id))?.deletedAt).toBeUndefined();
    expect(deleteChatMessage).not.toHaveBeenCalled();
  });

  it("toggles reactions offline with pair-cancel coalescing", async () => {
    vi.mocked(readBrowserOnline).mockReturnValue(false);
    const synced = cachedMessage("01ARZ3NDEKTSV4RRFFQ69G5FAW");
    await upsertChatMessageInCache(username, synced, false);

    const operations = createHybridMeetChatOperations(username, author);
    const once = await operations.react!(synced.id, "👍");
    expect(once.reactions).toEqual([{ emoji: "👍", authors: [author.id] }]);
    expect(await listMeetChatOutbox(username)).toHaveLength(1);

    const twice = await operations.react!(synced.id, "👍");
    expect(twice.reactions).toEqual([]);
    // Toggle + untoggle is a net zero — nothing left to replay.
    expect(await listMeetChatOutbox(username)).toHaveLength(0);
  });

  it("throws a plain 500 and the app's JSON 503 instead of queueing them", async () => {
    for (const error of [
      new ApiError("boom", 500),
      new ApiError("lock unavailable", 503, "lock_unavailable"),
    ]) {
      vi.mocked(sendChatMessage).mockRejectedValueOnce(error);
      const operations = createHybridMeetChatOperations(username, author);
      await expect(operations.sendMessage!("chat-general", "not queued")).rejects.toBe(error);
    }
    expect(await listMeetChatOutbox(username)).toHaveLength(0);
  });

  it("queues reactions when the host answers 503 and returns the optimistic toggle", async () => {
    vi.mocked(toggleChatReaction).mockRejectedValue(new ServerUnavailableError(503));
    const synced = cachedMessage("01ARZ3NDEKTSV4RRFFQ69G5FAX");
    await upsertChatMessageInCache(username, synced, false);

    const operations = createHybridMeetChatOperations(username, author);
    const optimistic = await operations.react!(synced.id, "🎉");

    expect(optimistic.reactions).toEqual([{ emoji: "🎉", authors: [author.id] }]);
    expect((await listMeetChatOutbox(username)).map((r) => r.op)).toEqual(["react"]);
  });

  it("replies against the thread root and bumps the parent replyCount", async () => {
    const parent = cachedMessage("01ARZ3NDEKTSV4RRFFQ69G5FAY", "root");
    await upsertChatMessageInCache(username, parent, false);
    vi.mocked(sendChatMessage).mockImplementation(async (_channelId, body) =>
      wireMessage({ id: body.id, body: body.body, parentId: body.parentId ?? null }),
    );

    const operations = createHybridMeetChatOperations(username, author);
    const reply = await operations.reply!(parent.id, "a reply");

    expect(reply.parentId).toBe(parent.id);
    expect(reply.threadId).toBe(parent.id);
    expect((await getCachedChatMessage(username, parent.id))?.replyCount).toBe(1);
  });

  it("passes channel shareWith through with full wire rights and updates the cache", async () => {
    const updated: WgwChatChannel = {
      id: "chat-general",
      name: "General",
      kind: "channel",
      scope: "personal",
      groupSlug: null,
      isSharee: false,
      shareWith: {
        bob: { mayRead: true, mayWrite: true, mayShare: false, mayDelete: false },
      },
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
    vi.mocked(patchChatChannel).mockResolvedValue(updated);

    const operations = createHybridMeetChatOperations(username, author);
    const channel = await operations.patchChannelShareWith!("chat-general", {
      bob: { mayRead: true, mayWrite: true },
    });

    expect(patchChatChannel).toHaveBeenCalledWith("chat-general", {
      shareWith: { bob: { mayRead: true, mayWrite: true, mayShare: false, mayDelete: false } },
    });
    expect(channel.shareWith).toEqual(updated.shareWith);

    vi.mocked(readBrowserOnline).mockReturnValue(false);
    await expect(
      operations.patchChannelShareWith!("chat-general", { carol: { mayRead: true } }),
    ).rejects.toThrow(/connection/i);
  });

  it("delegates searchSharePrincipals to the shared live principal search", async () => {
    const operations = createHybridMeetChatOperations(username, author);
    const principals = await operations.searchSharePrincipals!("bo");
    expect(searchCollectionSharePrincipals).toHaveBeenCalledWith("bo", username);
    expect(principals.map((row) => row.id)).toEqual(["bob"]);
  });

  describe("direct messages (chunk G)", () => {
    const dmChannel: WgwChatChannel = {
      id: "dm-0123456789abcdef0123456789abcdef01234567",
      name: "Bob",
      kind: "dm",
      scope: "personal",
      groupSlug: null,
      isSharee: false,
      shareWith: null,
      dmPeer: "bob",
      unreadCount: 0,
      myRights: {
        mayReadItems: true,
        mayWriteAll: true,
        mayWriteOwn: true,
        mayUpdatePrivate: true,
        mayRSVP: true,
        mayAdmin: false,
        mayDelete: true,
        mayShare: false,
      },
    } as WgwChatChannel;

    it("openDm returns the cached dm channel without a REST call", async () => {
      await upsertChatChannelInCache(username, dmChannel);

      const operations = createHybridMeetChatOperations(username, author);
      const channel = await operations.openDm!("bob");

      expect(channel.id).toBe(dmChannel.id);
      expect(openChatDm).not.toHaveBeenCalled();
    });

    it("openDm provisions via POST /chat/dms on a cache miss and caches the row", async () => {
      vi.mocked(openChatDm).mockResolvedValue(dmChannel);

      const operations = createHybridMeetChatOperations(username, author);
      const channel = await operations.openDm!("bob");

      expect(openChatDm).toHaveBeenCalledWith("bob");
      expect(channel.id).toBe(dmChannel.id);

      // Cached: the second open (and later sends/calls) skip the network.
      vi.mocked(openChatDm).mockClear();
      await operations.openDm!("bob");
      expect(openChatDm).not.toHaveBeenCalled();
    });

    it("sends to a virtual dm:{peer} id by provisioning and re-keys the saved message", async () => {
      vi.mocked(openChatDm).mockResolvedValue(dmChannel);
      vi.mocked(sendChatMessage).mockImplementation(async (channelId, body) =>
        wireMessage({ id: body.id, body: body.body, channelId }),
      );

      const operations = createHybridMeetChatOperations(username, author);
      const saved = await operations.sendMessage!("dm:bob", "hi bob");

      expect(openChatDm).toHaveBeenCalledWith("bob");
      expect(sendChatMessage).toHaveBeenCalledWith(
        dmChannel.id,
        expect.objectContaining({ body: "hi bob" }),
      );
      // The UI keeps addressing the conversation by the virtual DM-rail id.
      expect(saved.channelId).toBe("dm:bob");
      expect((await getCachedChatMessage(username, saved.id))?.channelId).toBe("dm:bob");
    });

    it("queues offline dm sends under the virtual id for the flush to resolve", async () => {
      vi.mocked(readBrowserOnline).mockReturnValue(false);

      const operations = createHybridMeetChatOperations(username, author);
      const optimistic = await operations.sendMessage!("dm:bob", "offline dm");

      expect(optimistic.channelId).toBe("dm:bob");
      expect(openChatDm).not.toHaveBeenCalled();
      const outbox = await listMeetChatOutbox(username);
      expect(outbox).toHaveLength(1);
      const payload = JSON.parse(outbox[0]!.payload) as MeetChatSendOutboxPayload;
      expect(payload.channelId).toBe("dm:bob");
    });

    it("re-keys dm edit/react responses onto the virtual channel id", async () => {
      await upsertChatChannelInCache(username, dmChannel);
      const cached = cachedMessage("01ARZ3NDEKTSV4RRFFQ69G5FC0", "dm body", "dm:bob");
      await upsertChatMessageInCache(username, cached, false);
      vi.mocked(patchChatMessage).mockResolvedValue(
        wireMessage({ id: cached.id, body: "dm body!", channelId: dmChannel.id }),
      );

      const operations = createHybridMeetChatOperations(username, author);
      const edited = await operations.editMessage!(cached.id, "dm body!");

      expect(edited.channelId).toBe("dm:bob");
      expect((await getCachedChatMessage(username, cached.id))?.channelId).toBe("dm:bob");
    });
  });

  describe("markChannelRead", () => {
    const rights = {
      mayReadItems: true,
      mayWriteAll: true,
      mayWriteOwn: true,
      mayUpdatePrivate: true,
      mayRSVP: true,
      mayAdmin: true,
      mayDelete: true,
      mayShare: true,
    } as const;

    function channelRow(
      overrides: Partial<WgwChatChannel> & Pick<WgwChatChannel, "id">,
    ): WgwChatChannel {
      return {
        name: overrides.name ?? "General",
        kind: "channel",
        scope: "personal",
        groupSlug: null,
        isSharee: false,
        shareWith: null,
        unreadCount: 2,
        myRights: rights,
        ...overrides,
      } as WgwChatChannel;
    }

    /** The post waits {@link READ_MARKER_COALESCE_MS} for more to carry (#2986). */
    const putsSettle = (times: number) =>
      vi.waitFor(() => expect(putChatReadMarker).toHaveBeenCalledTimes(times), {
        timeout: READ_MARKER_COALESCE_MS * 4,
      });

    it("PUTs the latest message marker online and zeros unread", async () => {
      const createdAt = Date.UTC(2026, 0, 15, 12, 0, 0);
      await upsertChatChannelInCache(username, channelRow({ id: "chat-general", unreadCount: 3 }));
      await upsertChatMessageInCache(
        username,
        { ...cachedMessage("01ARZ3NDEKTSV4RRFFQ69G5FD0", "hi"), createdAt },
        false,
      );
      vi.mocked(putChatReadMarker).mockResolvedValue(undefined);

      const operations = createHybridMeetChatOperations(username, author);
      await operations.markChannelRead!("chat-general");
      // The local count is zero at once; the post follows.
      expect((await listCachedChatChannels(username))[0]?.unreadCount).toBe(0);
      await putsSettle(1);

      expect(putChatReadMarker).toHaveBeenCalledWith("chat-general", {
        lastReadTs: "2026-01-15T12:00:00.000Z",
        lastReadUid: "01ARZ3NDEKTSV4RRFFQ69G5FD0",
      });
      expect((await listCachedChatChannels(username))[0]?.unreadCount).toBe(0);
    });

    it("resolves a virtual DM id onto the real collection before PUT", async () => {
      const dmChannel = channelRow({
        id: "dm-0123456789abcdef0123456789abcdef01234567",
        name: "Bob",
        kind: "dm",
        dmPeer: "bob",
        unreadCount: 4,
        myRights: { ...rights, mayAdmin: false, mayShare: false },
      });
      const createdAt = Date.UTC(2026, 2, 1, 8, 0, 0);
      await upsertChatChannelInCache(username, dmChannel);
      await upsertChatMessageInCache(
        username,
        { ...cachedMessage("01ARZ3NDEKTSV4RRFFQ69G5FD1", "dm", "dm:bob"), createdAt },
        false,
      );
      vi.mocked(putChatReadMarker).mockResolvedValue(undefined);

      const operations = createHybridMeetChatOperations(username, author);
      await operations.markChannelRead!("dm:bob");
      await putsSettle(1);

      expect(putChatReadMarker).toHaveBeenCalledWith(dmChannel.id, {
        lastReadTs: "2026-03-01T08:00:00.000Z",
        lastReadUid: "01ARZ3NDEKTSV4RRFFQ69G5FD1",
      });
      expect((await listCachedChatChannels(username))[0]?.unreadCount).toBe(0);
    });

    it("queues the marker offline and still zeros unread", async () => {
      vi.mocked(readBrowserOnline).mockReturnValue(false);
      await upsertChatChannelInCache(username, channelRow({ id: "chat-general", unreadCount: 2 }));
      await upsertChatMessageInCache(username, cachedMessage("01ARZ3NDEKTSV4RRFFQ69G5FD2"), false);

      const operations = createHybridMeetChatOperations(username, author);
      await operations.markChannelRead!("chat-general");

      expect((await listCachedChatChannels(username))[0]?.unreadCount).toBe(0);
      const outbox = await vi.waitFor(
        async () => {
          const rows = await listMeetChatOutbox(username);
          expect(rows).toHaveLength(1);
          return rows;
        },
        { timeout: READ_MARKER_COALESCE_MS * 4 },
      );
      expect(putChatReadMarker).not.toHaveBeenCalled();
      expect(outbox).toHaveLength(1);
      expect(outbox[0]?.op).toBe("readMarker");
      const payload = JSON.parse(outbox[0]!.payload) as MeetChatReadMarkerOutboxPayload;
      expect(payload.channelId).toBe("chat-general");
      expect(payload.lastReadUid).toBe("01ARZ3NDEKTSV4RRFFQ69G5FD2");
    });

    it("skips a duplicate PUT when unread is already 0 for the same last message", async () => {
      await upsertChatChannelInCache(username, channelRow({ id: "chat-general", unreadCount: 1 }));
      await upsertChatMessageInCache(username, cachedMessage("01ARZ3NDEKTSV4RRFFQ69G5FD3"), false);
      vi.mocked(putChatReadMarker).mockResolvedValue(undefined);

      const operations = createHybridMeetChatOperations(username, author);
      await operations.markChannelRead!("chat-general");
      await operations.markChannelRead!("chat-general");
      await putsSettle(1);
      // A later window with the same last message and nothing unread sends nothing.
      await operations.markChannelRead!("chat-general");
      await new Promise((resolve) => setTimeout(resolve, READ_MARKER_COALESCE_MS * 2));

      expect(putChatReadMarker).toHaveBeenCalledOnce();
    });

    it("sends the marker and the open channel's inbox rows in one post (#2986)", async () => {
      await upsertChatChannelInCache(username, channelRow({ id: "chat-general", unreadCount: 1 }));
      await upsertChatMessageInCache(username, cachedMessage("01ARZ3NDEKTSV4RRFFQ69G5FD4"), false);
      vi.mocked(putChatReadMarker).mockResolvedValue(undefined);

      const operations = createHybridMeetChatOperations(username, author);
      // The JMAP round and the inbox read land within the same moment.
      await operations.markChannelRead!("chat-general");
      const carried = operations.clearChannelNotifications!("chat-general", ["n-1", "n-2"]);
      await expect(carried).resolves.toBe(true);

      expect(putChatReadMarker).toHaveBeenCalledOnce();
      expect(putChatReadMarker).toHaveBeenCalledWith("chat-general", {
        lastReadTs: expect.any(String),
        lastReadUid: "01ARZ3NDEKTSV4RRFFQ69G5FD4",
        notificationIds: ["n-1", "n-2"],
      });
    });

    it("posts inbox rows even when the marker did not move", async () => {
      await upsertChatChannelInCache(username, channelRow({ id: "chat-general", unreadCount: 0 }));
      await upsertChatMessageInCache(username, cachedMessage("01ARZ3NDEKTSV4RRFFQ69G5FD5"), false);
      vi.mocked(putChatReadMarker).mockResolvedValue(undefined);
      const operations = createHybridMeetChatOperations(username, author);
      await operations.markChannelRead!("chat-general");
      await putsSettle(1);

      await expect(operations.clearChannelNotifications!("chat-general", ["n-3"])).resolves.toBe(
        true,
      );

      expect(putChatReadMarker).toHaveBeenLastCalledWith("chat-general", {
        lastReadTs: expect.any(String),
        lastReadUid: "01ARZ3NDEKTSV4RRFFQ69G5FD5",
        notificationIds: ["n-3"],
      });
    });

    it("hands inbox rows back when the post fails, so the inbox acks them itself", async () => {
      await upsertChatChannelInCache(username, channelRow({ id: "chat-general", unreadCount: 1 }));
      await upsertChatMessageInCache(username, cachedMessage("01ARZ3NDEKTSV4RRFFQ69G5FD6"), false);
      vi.mocked(putChatReadMarker).mockRejectedValue(new Error("server down"));
      const operations = createHybridMeetChatOperations(username, author);

      await expect(operations.clearChannelNotifications!("chat-general", ["n-4"])).resolves.toBe(
        false,
      );
    });

    it("PUTs a caught-up sentinel when unread is set but no messages are cached", async () => {
      await upsertChatChannelInCache(username, channelRow({ id: "chat-general", unreadCount: 5 }));
      vi.mocked(putChatReadMarker).mockResolvedValue(undefined);

      const operations = createHybridMeetChatOperations(username, author);
      await operations.markChannelRead!("chat-general");
      await putsSettle(1);

      expect(putChatReadMarker).toHaveBeenCalledWith("chat-general", {
        lastReadTs: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
        lastReadUid: MEET_CHAT_CAUGHT_UP_READ_UID,
      });
      expect((await listCachedChatChannels(username))[0]?.unreadCount).toBe(0);
    });
  });

  it("orders cached messages by (createdAt, ULID)", async () => {
    const early = { ...cachedMessage("01ARZ3NDEKTSV4RRFFQ69G5FB2", "b"), createdAt: 1000 };
    const earlySameTs = { ...cachedMessage("01ARZ3NDEKTSV4RRFFQ69G5FB1", "a"), createdAt: 1000 };
    const late = { ...cachedMessage("01ARZ3NDEKTSV4RRFFQ69G5FB0", "c"), createdAt: 2000 };
    await upsertChatMessageInCache(username, early, false);
    await upsertChatMessageInCache(username, late, false);
    await upsertChatMessageInCache(username, earlySameTs, false);

    const ordered = await listCachedChatMessages(username);
    expect(ordered.map((row) => row.body)).toEqual(["a", "b", "c"]);
  });

  describe("deleteChannel", () => {
    it("DELETEs online and drops the cached row", async () => {
      await upsertChatChannelInCache(username, {
        id: "chat-general",
        name: "General",
        kind: "channel",
        scope: "personal",
        groupSlug: null,
        isSharee: false,
        shareWith: null,
      } as WgwChatChannel);
      vi.mocked(deleteChatChannel).mockResolvedValue(undefined);

      const operations = createHybridMeetChatOperations(username, author);
      await operations.deleteChannel!("chat-general");

      expect(deleteChatChannel).toHaveBeenCalledWith("chat-general");
      expect(await listCachedChatChannels(username)).toEqual([]);
    });

    it("treats a gone channel as already deleted", async () => {
      await upsertChatChannelInCache(username, {
        id: "chat-gone",
        name: "Gone",
        kind: "channel",
        scope: "personal",
        groupSlug: null,
        isSharee: false,
        shareWith: null,
      } as WgwChatChannel);
      vi.mocked(deleteChatChannel).mockRejectedValue(new MeetChatRequestError("gone", 404));

      const operations = createHybridMeetChatOperations(username, author);
      await operations.deleteChannel!("chat-gone");

      expect(await listCachedChatChannels(username)).toEqual([]);
    });

    it("requires a connection", async () => {
      vi.mocked(readBrowserOnline).mockReturnValue(false);
      const operations = createHybridMeetChatOperations(username, author);
      await expect(operations.deleteChannel!("chat-general")).rejects.toThrow(/connection/i);
      expect(deleteChatChannel).not.toHaveBeenCalled();
    });
  });
});
