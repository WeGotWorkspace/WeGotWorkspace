// @vitest-environment jsdom
// #2841 chunk E: an external account (a Project collaborator invited as a guest) keeps no offline
// copy (#2840 chunk F), so Meet reads its channels from the server and writes nothing locally.
import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WgwChatChannel } from "@/lib/api/wgw/meet-chat";
import { forgetAccountOrigin, rememberAccountOrigin } from "@/lib/api/wgw/external-account";
import { DEFAULT_RTC_SETTINGS } from "@/lib/rtc/types";
import type { WorkspaceSession } from "@/lib/workspace/workspace-session";

const username = "gst-anna";

const session: WorkspaceSession = {
  user: { displayName: "Anna", initials: "A", username },
  viewerInboxLabel: "me",
};

const projectChannel = {
  id: "chat-launch",
  name: "Launch",
  kind: "channel",
  scope: "group",
  groupSlug: "studio",
  projectId: "p1",
  isSharee: false,
  shareWith: null,
  unreadCount: 0,
  myRights: {
    mayReadItems: true,
    mayWriteAll: true,
    mayWriteOwn: true,
    mayUpdatePrivate: true,
    mayRSVP: true,
    mayAdmin: false,
    mayDelete: false,
    mayShare: false,
  },
} as WgwChatChannel;

vi.mock("@/lib/offline/core/browser-online", () => ({
  readBrowserOnline: vi.fn(() => true),
  getConnectivitySnapshot: vi.fn(() => true),
  subscribeBrowserOnline: vi.fn(() => () => undefined),
  isServerUnreachableError: vi.fn(() => false),
}));

vi.mock("@/lib/api/wgw/meet", () => ({
  fetchMeetLiveBootstrap: vi.fn(),
}));

vi.mock("@/lib/api/wgw/meet-chat-directory", () => ({
  fetchMeetChatDirectory: vi.fn(),
}));

vi.mock("@/lib/api/wgw/meet-chat-jmap", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/wgw/meet-chat-jmap")>()),
  chatReadAll: vi.fn(),
}));

vi.mock("@/lib/api/wgw/meet-chat", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/wgw/meet-chat")>()),
  sendChatMessage: vi.fn(),
  patchChatMessage: vi.fn(),
  toggleChatReaction: vi.fn(),
  deleteChatMessage: vi.fn(),
}));

import { fetchMeetLiveBootstrap } from "@/lib/api/wgw/meet";
import { chatReadAll } from "@/lib/api/wgw/meet-chat-jmap";
import {
  deleteChatMessage,
  patchChatMessage,
  sendChatMessage,
  toggleChatReaction,
} from "@/lib/api/wgw/meet-chat";
import type { MeetAppBootstrap } from "@/lib/models/meet-types";
import {
  mergeRemoteMessage,
  removeRemoteChannel,
  removeRemoteMessage,
  replaceRemoteSnapshot,
} from "@/meet-core/src/use-meet-chat-external-inbound";
import { fetchMeetChatDirectory } from "@/lib/api/wgw/meet-chat-directory";
import { loadMeetChatBootstrapHybrid } from "@/lib/offline/meet-chat/meet-chat-hybrid-operations";

async function indexedDbNames(): Promise<string[]> {
  const rows = await indexedDB.databases();
  return rows.flatMap((row) => (row.name ? [row.name] : []));
}

describe("Meet bootstrap for an external account", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(fetchMeetLiveBootstrap).mockResolvedValue({
      session,
      data: { defaultDisplayName: "Anna", rtc: DEFAULT_RTC_SETTINGS },
    });
    vi.mocked(chatReadAll).mockResolvedValue({
      channels: [projectChannel],
      messages: [
        {
          id: "01HZZZZZZZZZZZZZZZZZZZZZZY",
          channelId: "chat-launch",
          authorId: "lead",
          authorName: "Lead",
          body: "kick-off at ten",
          createdAt: "2026-01-01T09:00:00Z",
          reactions: [],
          mentions: [],
        } as never,
      ],
    });
    vi.mocked(fetchMeetChatDirectory).mockResolvedValue({
      directory: [{ id: "lead", displayName: "Lead", principalType: "user" }],
      groups: [],
    });
    rememberAccountOrigin("guest");
  });

  afterEach(() => {
    forgetAccountOrigin();
  });

  it("lists the Project channel from the server and opens no device database", async () => {
    const before = await indexedDbNames();

    const result = await loadMeetChatBootstrapHybrid();

    expect(result.data.channels?.map((row) => row.id)).toEqual(["chat-launch"]);
    expect(result.data.messages?.map((row) => row.body)).toEqual(["kick-off at ten"]);
    expect(result.data.directory?.map((row) => row.id)).toEqual(["lead"]);
    expect(await indexedDbNames()).toEqual(before);
  });
});

describe("Meet operations for an external account", () => {
  afterEach(() => {
    forgetAccountOrigin();
  });

  it("are given without a device database, so the call layer can add startCall", async () => {
    rememberAccountOrigin("guest");
    const before = await indexedDbNames();
    const { createHybridMeetChatApiSource } = await import("@/meet-core/src/meet-chat-api-source");

    const operations = createHybridMeetChatApiSource().createOperations({
      session,
      data: { defaultDisplayName: "Anna", rtc: DEFAULT_RTC_SETTINGS },
    });

    expect(operations?.sendMessage).toBeTypeOf("function");
    expect(operations?.newMessageId).toBeTypeOf("function");
    expect(await indexedDbNames()).toEqual(before);
  });

  it("send a channel message to the server and write nothing locally", async () => {
    rememberAccountOrigin("guest");
    const before = await indexedDbNames();
    vi.mocked(sendChatMessage).mockResolvedValue({
      id: "01HZZZZZZZZZZZZZZZZZZZZZZZ",
      channelId: "chat-launch",
      authorId: username,
      authorName: "Anna",
      body: "see you there",
      createdAt: "2026-01-01T10:00:00Z",
      reactions: [],
      mentions: [],
    } as never);
    const { createHybridMeetChatApiSource } = await import("@/meet-core/src/meet-chat-api-source");
    const operations = createHybridMeetChatApiSource().createOperations({
      session,
      data: { defaultDisplayName: "Anna", rtc: DEFAULT_RTC_SETTINGS },
    });
    const messageId = operations!.newMessageId!();

    const saved = await operations!.sendMessage!("chat-launch", " see you there ", { messageId });

    expect(sendChatMessage).toHaveBeenCalledWith("chat-launch", {
      id: messageId,
      body: "see you there",
    });
    expect(saved.body).toBe("see you there");
    expect(await indexedDbNames()).toEqual(before);
  });

  it("send a thread reply, edit, reaction and delete to the server and write nothing locally", async () => {
    rememberAccountOrigin("guest");
    const before = await indexedDbNames();
    const wire = {
      id: "01HZZZZZZZZZZZZZZZZZZZZZZZ",
      channelId: "chat-launch",
      authorId: username,
      authorName: "Anna",
      body: "thread note",
      createdAt: "2026-01-01T10:00:00Z",
      reactions: [],
      mentions: [],
    } as never;
    vi.mocked(sendChatMessage).mockResolvedValue(wire);
    vi.mocked(patchChatMessage).mockResolvedValue(wire);
    vi.mocked(toggleChatReaction).mockResolvedValue(wire);
    vi.mocked(deleteChatMessage).mockResolvedValue(undefined);
    const { createHybridMeetChatApiSource } = await import("@/meet-core/src/meet-chat-api-source");
    const operations = createHybridMeetChatApiSource().createOperations({
      session,
      data: { defaultDisplayName: "Anna", rtc: DEFAULT_RTC_SETTINGS },
    })!;
    const messageId = operations.newMessageId!();

    await operations.sendMessage!("chat-launch", "thread note", { messageId, parentId: "root-1" });
    await operations.editMessage!("m1", "edited");
    await operations.react!("m1", "👍");
    await operations.deleteMessage!("m1");

    expect(sendChatMessage).toHaveBeenCalledWith("chat-launch", {
      id: messageId,
      body: "thread note",
      parentId: "root-1",
    });
    expect(patchChatMessage).toHaveBeenCalledWith("m1", { body: "edited" });
    expect(toggleChatReaction).toHaveBeenCalledWith("m1", "👍");
    expect(deleteChatMessage).toHaveBeenCalledWith("m1", undefined);
    expect(await indexedDbNames()).toEqual(before);
  });
});

describe("in-memory inbound merge for an external account", () => {
  const base: MeetAppBootstrap = {
    session,
    data: {
      defaultDisplayName: "Anna",
      rtc: DEFAULT_RTC_SETTINGS,
      channels: [],
      messages: [],
    },
  };
  const wireMessage = (id: string, body: string) =>
    ({
      id,
      channelId: "chat-launch",
      authorId: "lead",
      authorName: "Lead",
      body,
      createdAt: "2026-01-01T11:00:00Z",
      reactions: [],
      mentions: [],
    }) as never;

  it("adds, replaces and removes messages without opening a database", async () => {
    const before = await indexedDbNames();

    const added = mergeRemoteMessage(base, wireMessage("m1", "agenda is in the folder"));
    expect(added?.data.messages?.map((row) => row.body)).toEqual(["agenda is in the folder"]);

    const replaced = mergeRemoteMessage(added, wireMessage("m1", "agenda moved"));
    expect(replaced?.data.messages?.map((row) => row.body)).toEqual(["agenda moved"]);

    const snapshot = replaceRemoteSnapshot(replaced, {
      channels: [projectChannel as never],
      messages: [wireMessage("m2", "fresh")],
    });
    expect(snapshot?.data.channels?.map((row) => row.id)).toEqual(["chat-launch"]);
    expect(snapshot?.data.messages?.map((row) => row.id)).toEqual(["m2"]);

    expect(removeRemoteMessage(snapshot, "m2")?.data.messages).toEqual([]);
    expect(removeRemoteChannel(snapshot, "chat-launch")?.data.messages).toEqual([]);
    expect(await indexedDbNames()).toEqual(before);
  });
});

describe("the guest's own writes kept in memory", () => {
  const row = (id: string, body: string, extra: Record<string, unknown> = {}) => ({
    id,
    channelId: "chat-launch",
    authorId: username,
    authorName: "Anna",
    body,
    createdAt: 1,
    reactions: [],
    mentions: [],
    previews: [],
    ...extra,
  });
  const wire = (id: string, body: string, extra: Record<string, unknown> = {}) =>
    ({
      id,
      channelId: "chat-launch",
      authorId: username,
      authorName: "Anna",
      body,
      createdAt: "2026-01-01T10:00:00Z",
      reactions: [],
      mentions: [],
      ...extra,
    }) as never;

  afterEach(() => {
    forgetAccountOrigin();
  });

  it("survive a later member message, bump the reply count and tombstone a delete", async () => {
    rememberAccountOrigin("guest");
    const before = await indexedDbNames();
    const { createExternalMeetChatOperations } =
      await import("@/lib/offline/meet-chat/meet-chat-hybrid-operations");
    const { withOwnWritesInMemory, mergeRemoteMessage } =
      await import("@/meet-core/src/use-meet-chat-external-inbound");
    let state: MeetAppBootstrap | null = {
      session,
      data: {
        defaultDisplayName: "Anna",
        rtc: DEFAULT_RTC_SETTINGS,
        channels: [],
        messages: [row("root-1", "kick-off", { replyCount: 0 })] as never,
      },
    };
    const patch = (update: (prev: MeetAppBootstrap | null) => MeetAppBootstrap | null) => {
      state = update(state);
    };
    const operations = withOwnWritesInMemory(
      createExternalMeetChatOperations({ displayName: "Anna" } as never),
      patch,
    )!;

    vi.mocked(sendChatMessage).mockResolvedValueOnce(wire("m1", "see you there"));
    await operations.sendMessage!("chat-launch", "see you there");
    vi.mocked(sendChatMessage).mockResolvedValueOnce(
      wire("m2", "thread note", { parentId: "root-1" }),
    );
    await operations.sendMessage!("chat-launch", "thread note", { parentId: "root-1" });
    vi.mocked(patchChatMessage).mockResolvedValueOnce(wire("m1", "see you at ten"));
    await operations.editMessage!("m1", "see you at ten");

    // A member's message merges in: the guest's rows stay.
    state = mergeRemoteMessage(state, {
      ...(wire("m3", "agenda") as object),
      authorId: "lead",
    } as never);
    const rows = state!.data.messages!;
    expect(rows.map((message) => message.id)).toEqual(["root-1", "m1", "m2", "m3"]);
    expect(rows.find((message) => message.id === "m1")?.body).toBe("see you at ten");
    expect(rows.find((message) => message.id === "root-1")?.replyCount).toBe(1);

    vi.mocked(deleteChatMessage).mockResolvedValueOnce(undefined);
    await operations.deleteMessage!("m1");
    const tombstone = state!.data.messages!.find((message) => message.id === "m1");
    expect(tombstone?.body).toBe("");
    expect(tombstone?.deletedAt).toBeTypeOf("number");
    expect(await indexedDbNames()).toEqual(before);
  });
});
