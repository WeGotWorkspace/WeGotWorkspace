/** @vitest-environment jsdom */
// The channel list over JMAP pages through ChatChannel/query (paging rule #3134): one
// page and the total per request, never a get-all.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { JmapChatClient, JmapClient, MockJmapServer } from "@/lib/jmap-client";

let server: MockJmapServer;

// The app's chat client talks to the mock server through `wgwFetch`.
vi.mock("@/lib/api/wgw/http", () => ({
  wgwApiBaseUrl: () => "/api/v1",
  wgwFetch: (path: string, init: RequestInit) =>
    server.fetch(path === "/jmap/session" ? server.sessionUrl : server.apiUrl, init),
  wgwIsGuestSession: () => false,
  wgwGuestSharePath: () => null,
  wgwSignedInUsername: () => "ada",
}));

import {
  chatReadAll,
  MeetChatRequestError,
  resetMeetChatJmapForTests,
} from "@/lib/api/wgw/meet-chat-jmap";
import {
  findChatChannelForRoom,
  queryChatChannels,
  type WgwChatChannel,
} from "@/lib/api/wgw/meet-chat";

function seed(id: string, name: string, extra: Partial<WgwChatChannel> = {}): void {
  server.seedRecord("ChatChannel", { id, name, kind: "channel", ...extra } as never);
}

function channelGets(): Record<string, unknown>[] {
  return server.methodCalls.filter(([name]) => name === "ChatChannel/get").map(([, args]) => args);
}

describe("channel list over ChatChannel/query", () => {
  beforeEach(() => {
    server = new MockJmapServer();
    resetMeetChatJmapForTests();
  });

  it("reads one page in name order with the total, in one request", async () => {
    for (const name of ["delta", "Alpha", "charlie", "bravo"]) seed(`chat-${name}`, name);
    seed("dm-1", "zed", { kind: "dm" });
    server.requestCount = 0;

    const page = await queryChatChannels({ position: 1, limit: 2 });

    expect(page.channels.map((row) => row.name)).toEqual(["bravo", "charlie"]);
    expect([page.position, page.total]).toEqual([1, 5]);
    expect(server.requestCount).toBe(1);
    expect(channelGets()).toEqual([
      expect.objectContaining({ "#ids": expect.objectContaining({ name: "ChatChannel/query" }) }),
    ]);

    const channelsOnly = await queryChatChannels({ filter: { kind: "channel" } });
    expect(channelsOnly.total).toBe(4);
    expect(channelsOnly.channels.some((row) => row.kind === "dm")).toBe(false);
  });

  it("caps a page at the default page size and at what one get may return", async () => {
    for (let i = 0; i < 120; i += 1) seed(`chat-${String(i).padStart(3, "0")}`, `c${i}`);

    const first = await queryChatChannels();
    expect([first.channels.length, first.total]).toEqual([100, 120]);
    await queryChatChannels({ limit: 10_000 });
    const limits = server.methodCalls
      .filter(([name]) => name === "ChatChannel/query")
      .map(([, args]) => args.limit);
    expect(limits).toEqual([100, 500]);
  });

  it("finds the channel of a room with one filtered page of at most one", async () => {
    seed("chat-general", "General");
    seed("chat-standup", "Standup", { kind: "meeting", guestRoomCode: "h8y8-ewp6-al8n" });

    expect((await findChatChannelForRoom("H8Y8-EWP6-AL8N"))?.id).toBe("chat-standup");
    expect((await findChatChannelForRoom("general"))?.id).toBe("chat-general");
    expect(await findChatChannelForRoom("aaaa-bbbb-cccc")).toBeNull();
    const queries = server.methodCalls.filter(([name]) => name === "ChatChannel/query");
    expect(queries.every(([, args]) => args.limit === 1 && "room" in (args.filter as object))).toBe(
      true,
    );
  });

  it("a refused page is a MeetChatRequestError", async () => {
    await expect(
      queryChatChannels({ filter: { kind: "channel", room: "x", extra: 1 } as never }),
    ).rejects.toMatchObject({ code: "unsupportedFilter" });
    await expect(queryChatChannels({ filter: { extra: 1 } as never })).rejects.toBeInstanceOf(
      MeetChatRequestError,
    );
  });

  it("an external account reads every channel page and every message", async () => {
    for (let i = 0; i < 150; i += 1) {
      const id = `chat-${String(i).padStart(3, "0")}`;
      seed(id, id);
      server.seedRecord("ChatMessage", { id: `m-${i}`, channelId: id, body: `#${i}` } as never);
    }
    server.requestCount = 0;

    const { channels, messages } = await chatReadAll<WgwChatChannel, { id: string }>();

    expect(channels).toHaveLength(150);
    expect(messages).toHaveLength(150);
    // The first page with the messages, then the second page.
    expect(server.requestCount).toBe(2);
    expect(channelGets().every((args) => args.ids === undefined)).toBe(true);
  });

  it("the live adapter's full resync pages the channels too", async () => {
    for (let i = 0; i < 230; i += 1) seed(`chat-${String(i).padStart(3, "0")}`, `c${i}`);
    const client = new JmapClient({ sessionUrl: server.sessionUrl, fetch: server.fetch });
    await client.connect();
    server.requestCount = 0;

    const all = await new JmapChatClient(client).getAllChannels(server.accountId);

    expect(all.list).toHaveLength(230);
    expect(server.requestCount).toBe(3);
    expect(all.state).toBe(server.state);
    expect(client.getState(server.accountId, "ChatChannel")).toBe(server.state);
  });
});
