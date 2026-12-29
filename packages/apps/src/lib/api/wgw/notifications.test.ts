import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/api/wgw/http", () => ({
  wgwFetch: vi.fn(),
  wgwReadJson: vi.fn(),
  wgwApiBaseUrl: () => "/api/v1",
  wgwIsGuestSession: () => false,
  wgwGuestSharePath: () => null,
  wgwSignedInUsername: () => "ada",
}));

import { wgwFetch } from "@/lib/api/wgw/http";
import { WgwRequestError } from "@/lib/api/wgw/request-error";
import {
  ackLocalNotifications,
  ackNotifications,
  listNotifications,
  resetNotificationsJmapClientForTests,
  subscribePush,
} from "./notifications";

const NOTIFICATIONS = "urn:wgw:jmap:notifications";

const session = {
  capabilities: {
    "urn:ietf:params:jmap:core": {},
    "urn:ietf:params:jmap:tasks": {},
    [NOTIFICATIONS]: {},
  },
  accounts: { ada: { name: "ada", isPersonal: true, isReadOnly: false, accountCapabilities: {} } },
  primaryAccounts: { [NOTIFICATIONS]: "ada" },
  apiUrl: "/api/v1/jmap",
  state: "s1",
};

type Call = [string, Record<string, unknown>, string];

/** Answers the session, then each JMAP POST with `answer`; records every request. */
function serveJmap(answer: (calls: Call[]) => Call[] | Response) {
  const sent: { path: string; init: RequestInit | undefined; calls: Call[] }[] = [];
  vi.mocked(wgwFetch).mockImplementation(async (path, init) => {
    if (path === "/jmap/session") return Response.json(session);
    const calls = (JSON.parse(String(init?.body)) as { methodCalls: Call[] }).methodCalls;
    sent.push({ path, init, calls });
    const out = answer(calls);
    return out instanceof Response
      ? out
      : Response.json({ methodResponses: out, sessionState: "s1" });
  });
  return sent;
}

const row = (id: string) => ({
  id,
  eventId: "e-" + id,
  domain: "docs",
  action: "shared",
  data: null,
  title: "t",
  body: null,
  navigate: "/docs",
  tag: null,
  projectId: null,
  groupSlug: null,
  readAt: null,
  createdAt: "2026-12-28T10:00:00Z",
});

describe("listNotifications over JMAP", () => {
  beforeEach(() => {
    vi.mocked(wgwFetch).mockReset();
    resetNotificationsJmapClientForTests();
  });

  it("reads the unread bell with one query + get, newest first, and counts from the total", async () => {
    const sent = serveJmap(() => [
      ["Notification/query", { ids: ["b", "a"], total: 7, queryState: "3" }, "q"],
      ["Notification/get", { list: [row("b"), row("a")], state: "3", notFound: [] }, "g"],
    ]);

    const inbox = await listNotifications({ unread: true, foreground: true });

    expect(inbox).toEqual({ list: [row("b"), row("a")], unreadCount: 7 });
    expect(sent).toHaveLength(1);
    expect(sent[0]?.path).toBe("/jmap");
    expect(sent[0]?.calls).toEqual([
      [
        "Notification/query",
        {
          accountId: "ada",
          filter: { isUnread: true },
          sort: [{ property: "createdAt", isAscending: false }],
          limit: 100,
          calculateTotal: true,
        },
        "q",
      ],
      [
        "Notification/get",
        { accountId: "ada", "#ids": { resultOf: "q", name: "Notification/query", path: "/ids" } },
        "g",
      ],
    ]);
    expect(new Headers(sent[0]?.init?.headers).get("X-WGW-Traffic")).toBeNull();
  });

  it("marks the backup poll as background traffic", async () => {
    const sent = serveJmap(() => [
      ["Notification/query", { ids: [], total: 0 }, "q"],
      ["Notification/get", { list: [] }, "g"],
    ]);

    await listNotifications({ unread: true, foreground: false });

    expect(new Headers(sent[0]?.init?.headers).get("X-WGW-Traffic")).toBe("background");
  });

  it("reads the whole inbox with the unread count from a second query", async () => {
    const sent = serveJmap(() => [
      ["Notification/query", { ids: ["a"], total: 40 }, "q"],
      ["Notification/get", { list: [row("a")] }, "g"],
      ["Notification/query", { ids: ["a"], total: 3 }, "u"],
    ]);

    const inbox = await listNotifications({ foreground: true });

    expect(inbox.unreadCount).toBe(3);
    expect(sent[0]?.calls[0]?.[1]).not.toHaveProperty("filter");
    expect(sent[0]?.calls[2]?.[1]).toMatchObject({ filter: { isUnread: true }, limit: 1 });
  });

  it("reads the session once per page", async () => {
    serveJmap(() => [
      ["Notification/query", { ids: [], total: 0 }, "q"],
      ["Notification/get", { list: [] }, "g"],
    ]);

    await listNotifications({ unread: true });
    await listNotifications({ unread: true });

    const sessionReads = vi
      .mocked(wgwFetch)
      .mock.calls.filter(([path]) => path === "/jmap/session");
    expect(sessionReads).toHaveLength(1);
  });
});

describe("ackNotifications and ackLocalNotifications over JMAP", () => {
  beforeEach(() => {
    vi.mocked(wgwFetch).mockReset();
    resetNotificationsJmapClientForTests();
  });

  it("marks rows read with one Notification/set", async () => {
    const sent = serveJmap(() => [["Notification/set", { updated: { a: {}, b: {} } }, "s"]]);

    await ackNotifications(["a", "b"]);

    const [name, args] = sent[0]?.calls[0] ?? [];
    expect(name).toBe("Notification/set");
    expect(Object.keys(args?.update as object)).toEqual(["a", "b"]);
    expect((args?.update as Record<string, { readAt: string }>).a?.readAt).toMatch(/^\d{4}-/);
  });

  it("local-acks with Notification/localAck", async () => {
    const sent = serveJmap(() => [["Notification/localAck", { accountId: "ada" }, "a"]]);

    await ackLocalNotifications(["a"]);

    expect(sent[0]?.calls).toEqual([
      ["Notification/localAck", { accountId: "ada", ids: ["a"] }, "a"],
    ]);
  });

  it("sends nothing for no ids", async () => {
    serveJmap(() => []);

    await ackNotifications([]);
    await ackLocalNotifications([]);

    expect(wgwFetch).not.toHaveBeenCalled();
  });

  it("throws a method error as a 4xx the read-ack queue does not retry", async () => {
    serveJmap(() => [["error", { type: "invalidArguments" }, "s"]]);

    const error = await ackNotifications(["a"]).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(WgwRequestError);
    expect((error as WgwRequestError).status).toBe(400);
  });
});

describe("subscribePush", () => {
  beforeEach(() => {
    vi.mocked(wgwFetch).mockReset();
    vi.mocked(wgwFetch).mockResolvedValue(new Response("{}", { status: 201 }));
  });

  it("sends the app scope with the endpoint and keys", async () => {
    await subscribePush(
      { endpoint: "https://push.example/1", keys: { p256dh: "a", auth: "b" } },
      "/docs",
    );

    const [path, init] = vi.mocked(wgwFetch).mock.calls[0] ?? [];
    expect(path).toBe("/notifications/push/subscriptions");
    expect(init?.method).toBe("POST");
    expect(JSON.parse(String(init?.body))).toEqual({
      endpoint: "https://push.example/1",
      keys: { p256dh: "a", auth: "b" },
      scope: "/docs",
    });
  });

  it("leaves the scope out when the app is not known", async () => {
    await subscribePush(
      { endpoint: "https://push.example/1", keys: { p256dh: "a", auth: "b" } },
      null,
    );

    const [, init] = vi.mocked(wgwFetch).mock.calls[0] ?? [];
    expect(JSON.parse(String(init?.body))).toEqual({
      endpoint: "https://push.example/1",
      keys: { p256dh: "a", auth: "b" },
    });
  });

  it("throws when the server refuses the subscription", async () => {
    vi.mocked(wgwFetch).mockResolvedValue(new Response("{}", { status: 422 }));

    await expect(
      subscribePush({ endpoint: "https://push.example/1", keys: { p256dh: "a", auth: "b" } }, "/"),
    ).rejects.toThrow("422");
  });
});

describe("notification request failures", () => {
  beforeEach(() => {
    vi.mocked(wgwFetch).mockReset();
    resetNotificationsJmapClientForTests();
  });

  it("throws a WgwRequestError with the HTTP status of the JMAP request", async () => {
    serveJmap(() => new Response("", { status: 503 }));

    const error = await listNotifications().catch((e: unknown) => e);

    expect(error).toBeInstanceOf(WgwRequestError);
    expect((error as WgwRequestError).message).toBe("Notification/query failed (503)");
    expect((error as WgwRequestError).status).toBe(503);
    expect((error as WgwRequestError).name).toBe("Error");
  });

  it("passes a session failure on with its status", async () => {
    vi.mocked(wgwFetch).mockResolvedValue(new Response("", { status: 401 }));

    const error = await ackNotifications(["a"]).catch((e: unknown) => e);

    expect((error as WgwRequestError).status).toBe(401);
  });
});
