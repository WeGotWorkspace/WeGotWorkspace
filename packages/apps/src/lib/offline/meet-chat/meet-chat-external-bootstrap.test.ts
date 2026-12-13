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
}));

import { fetchMeetLiveBootstrap } from "@/lib/api/wgw/meet";
import { listChatChannels } from "@/lib/api/wgw/meet-chat";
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

    expect(operations).toEqual({});
    expect(await indexedDbNames()).toEqual(before);
  });
});
