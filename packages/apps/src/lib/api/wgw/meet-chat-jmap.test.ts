/** @vitest-environment jsdom */
// Chat writes go over JMAP (ChatMessage/set, ChatChannel/set): one request per write
// after the session, and a refusal carries the status REST answered for it.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const sent: { url: string; body: unknown }[] = [];
let answer: (call: [string, Record<string, unknown>, string]) => unknown = () => ({});

vi.mock("@/lib/api/wgw/http", () => ({
  wgwApiBaseUrl: () => "/api/v1",
  wgwIsGuestSession: () => false,
  wgwGuestSharePath: () => null,
  wgwSignedInUsername: () => "bob",
  wgwFetch: vi.fn(async (url: string, init: RequestInit) => {
    if (url === "/jmap/session") {
      return Response.json({
        capabilities: { "urn:ietf:params:jmap:core": {}, "urn:wgw:jmap:notes": {} },
        primaryAccounts: { "urn:wgw:jmap:chat": "bob" },
        apiUrl: "/api/v1/jmap",
        state: "s1",
      });
    }
    const body = JSON.parse(String(init.body)) as {
      methodCalls: [string, Record<string, unknown>, string][];
    };
    sent.push({ url, body });
    const call = body.methodCalls[0];
    return Response.json({
      sessionState: "s1",
      methodResponses: [[call[0], answer(call), call[2]]],
    });
  }),
}));

import {
  chatSetCreate,
  chatSetDestroy,
  chatSetUpdate,
  MeetChatRequestError,
  resetMeetChatJmapForTests,
} from "@/lib/api/wgw/meet-chat-jmap";
import { chatAttachmentsToWire } from "@/lib/api/wgw/meet-chat";

describe("chat writes over JMAP", () => {
  beforeEach(() => {
    sent.length = 0;
    resetMeetChatJmapForTests();
  });
  afterEach(() => {
    answer = () => ({});
  });

  it("creates a message with the client id and answers the stored message", async () => {
    answer = ([, args]) => ({
      created: { c0: { ...(args.create as { c0: object }).c0, authorId: "bob" } },
    });

    const message = await chatSetCreate<{ id: string; authorId: string }>("ChatMessage", {
      channelId: "general",
      id: "01JZ0000000000000000000040",
      body: "hi",
    });

    expect(message).toMatchObject({ id: "01JZ0000000000000000000040", authorId: "bob" });
    expect(sent).toHaveLength(1);
    expect(sent[0]?.url).toBe("/jmap");
    expect(sent[0]?.body).toMatchObject({
      using: ["urn:ietf:params:jmap:core", "urn:wgw:jmap:chat"],
      methodCalls: [
        [
          "ChatMessage/set",
          {
            accountId: "bob",
            create: { c0: { channelId: "general", id: "01JZ0000000000000000000040", body: "hi" } },
          },
          expect.any(String),
        ],
      ],
    });
  });

  it("keeps the session: a second write is one more request", async () => {
    answer = ([, args]) => ({
      updated: { m1: { id: "m1", ...(args.update as { m1: object }).m1 } },
    });
    await chatSetUpdate("ChatMessage", "m1", { body: "a" });
    await chatSetUpdate("ChatMessage", "m1", { toggleReaction: "👍" });

    expect(sent.map((request) => request.body)).toMatchObject([
      { methodCalls: [["ChatMessage/set", { update: { m1: { body: "a" } } }, expect.any(String)]] },
      {
        methodCalls: [
          ["ChatMessage/set", { update: { m1: { toggleReaction: "👍" } } }, expect.any(String)],
        ],
      },
    ]);
  });

  it.each([
    ["notFound", 404],
    ["forbidden", 403],
    ["invalidProperties", 400],
    ["rateLimit", 429],
    ["serverFail", 500],
  ])("a %s refusal is a MeetChatRequestError with status %i", async (type, status) => {
    answer = () => ({ notDestroyed: { m1: { type, description: "no" } } });

    const error = await chatSetDestroy("ChatMessage", "m1").catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(MeetChatRequestError);
    expect(error).toMatchObject({ status, code: type, detail: "no" });
  });

  it("names an upload by its blob and a stored image by its node", () => {
    expect(
      chatAttachmentsToWire([
        { nodeId: "", blobId: "b1", name: "a.png", type: "image/png", size: 1 },
        { nodeId: "fn-2", name: "b.png", type: "image/png", size: 1 },
      ]),
    ).toEqual([
      { blobId: "b1", name: "a.png" },
      { nodeId: "fn-2", name: "b.png" },
    ]);
  });
});
