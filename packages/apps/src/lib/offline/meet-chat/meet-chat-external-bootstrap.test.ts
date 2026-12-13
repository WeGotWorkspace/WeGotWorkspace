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
  isFetchNetworkError: vi.fn(() => false),
}));

vi.mock("@/lib/api/wgw/meet", () => ({
  fetchMeetLiveBootstrap: vi.fn(),
}));

vi.mock("@/lib/api/wgw/meet-chat-directory", () => ({
  fetchMeetChatDirectory: vi.fn(),
}));

vi.mock("@/lib/api/wgw/meet-chat", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/wgw/meet-chat")>()),
  listChatChannels: vi.fn(),
  listChatMessages: vi.fn(),
  sendChatMessage: vi.fn(),
}));

import { fetchMeetLiveBootstrap } from "@/lib/api/wgw/meet";
import { listChatChannels, listChatMessages, sendChatMessage } from "@/lib/api/wgw/meet-chat";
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
    vi.mocked(listChatChannels).mockResolvedValue([projectChannel]);
    vi.mocked(listChatMessages).mockResolvedValue({
      list: [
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
      hasMore: false,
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
});
