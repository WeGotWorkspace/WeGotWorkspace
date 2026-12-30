// An external account reads the first channel page and every message in one JMAP request
// (#3218), and fetches the ids again in chunks when there are more than one get may carry.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MockJmapServer } from "@/lib/jmap-client";

const servers = vi.hoisted(() => ({ current: null as null | MockJmapServer }));

vi.mock("@/lib/api/wgw/http", () => ({
  wgwApiBaseUrl: () => "/api/v1",
  wgwIsGuestSession: () => false,
  wgwGuestSharePath: () => null,
  wgwSignedInUsername: () => "bob",
  wgwFetch: vi.fn(async (path: string, init: RequestInit) => {
    const server = servers.current!;
    const url = path === "/jmap/session" ? server.sessionUrl : server.apiUrl;
    return server.fetch(url, init);
  }),
}));

import { chatReadAll, resetMeetChatJmapForTests } from "@/lib/api/wgw/meet-chat-jmap";

type Row = { id: string; channelId: string; body: string };

function seed(server: MockJmapServer, messages: number): Row[] {
  server.seedRecord("ChatChannel", { id: "chat-launch", name: "Launch" } as never);
  const rows: Row[] = [];
  for (let n = 0; n < messages; n++) {
    const row = {
      id: `01J${String(n).padStart(23, "0")}`,
      channelId: "chat-launch",
      body: `m${n}`,
    };
    server.seedRecord("ChatMessage", row as never);
    rows.push(row);
  }
  return rows;
}

describe("chatReadAll", () => {
  let server: MockJmapServer;

  beforeEach(() => {
    server = new MockJmapServer();
    servers.current = server;
    resetMeetChatJmapForTests();
  });

  it("reads a channel page and the messages in one request, the gets by reference", async () => {
    const rows = seed(server, 3);

    const result = await chatReadAll<{ id: string }, Row>();

    expect(result.channels.map((row) => row.id)).toEqual(["chat-launch"]);
    expect(result.messages.map((row) => row.body).sort()).toEqual(rows.map((row) => row.body));
    expect(server.requestCount).toBe(1);
    expect(server.methodCalls.map(([name]) => name)).toEqual([
      "ChatChannel/query",
      "ChatChannel/get",
      "ChatMessage/query",
      "ChatMessage/get",
    ]);
    // Paging rule #3134: the channels come as a page, never a get-all.
    expect(server.methodCalls[1]?.[1]).toMatchObject({
      "#ids": { resultOf: server.methodCalls[0]?.[2], path: "/ids" },
    });
    expect(server.methodCalls[3]?.[1]).toMatchObject({
      "#ids": { resultOf: server.methodCalls[2]?.[2], path: "/ids" },
    });
  });

  it("fetches more messages than one get may carry in chunks", async () => {
    const rows = seed(server, 1_200);

    const result = await chatReadAll<{ id: string }, Row>();

    expect(result.messages).toHaveLength(rows.length);
    expect(new Set(result.messages.map((row) => row.id))).toEqual(
      new Set(rows.map((row) => row.id)),
    );
    // The batched get answers requestTooLarge; three chunks of at most 500 follow.
    expect(server.requestCount).toBe(4);
  });
});
