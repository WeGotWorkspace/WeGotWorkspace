import { describe, expect, it, vi } from "vitest";
import { JmapClient } from "../core/JmapClient.js";
import { isReadOnly, isSharedRead, JmapReadCache } from "../core/read-cache.js";
import {
  CALENDARS_CAPABILITY,
  CORE_CAPABILITY,
  type JmapInvocation,
  type JmapResponse,
  type JmapSession,
} from "../core/types.js";

const USING = ["urn:ietf:params:jmap:core", "urn:ietf:params:jmap:calendars"];

function calendarGet(id: string): JmapInvocation[] {
  return [["Calendar/get", { accountId: "alice", ids: null }, id]];
}

function answer(id: string, state = "s1"): JmapResponse {
  return {
    methodResponses: [["Calendar/get", { accountId: "alice", state, list: [] }, id]],
    sessionState: "x",
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

describe("isSharedRead / isReadOnly", () => {
  it("shares only /get and /query calls", () => {
    expect(isSharedRead(calendarGet("c0"))).toBe(true);
    expect(isSharedRead([["Calendar/changes", { accountId: "a", sinceState: "1" }, "c0"]])).toBe(
      false,
    );
    expect(isSharedRead([])).toBe(false);
  });

  it("counts /changes as read-only, /set as a write", () => {
    expect(isReadOnly([["Calendar/changes", {}, "c0"]])).toBe(true);
    expect(isReadOnly([["Calendar/set", {}, "c0"]])).toBe(false);
    expect(isReadOnly([["TeamMember/getAvailability", {}, "c0"]])).toBe(true);
    expect(isReadOnly([["Notification/localAck", {}, "c0"]])).toBe(true);
  });
});

describe("JmapReadCache", () => {
  it("joins a read in flight and gives each caller its own call ids", async () => {
    const cache = new JmapReadCache({ keepMs: 3_000 });
    const sent = deferred<JmapResponse>();
    const send = vi.fn(() => sent.promise);

    const first = cache.read(USING, calendarGet("c0"), send);
    const second = cache.read(USING, calendarGet("c7"), send);
    sent.resolve(answer("c0"));

    expect((await first).methodResponses[0]?.[2]).toBe("c0");
    expect((await second).methodResponses[0]?.[2]).toBe("c7");
    expect(send).toHaveBeenCalledOnce();
  });

  it("hands out copies, so one caller cannot change another's answer", async () => {
    const cache = new JmapReadCache({ keepMs: 3_000 });
    const send = vi.fn(async () => answer("c0"));
    const first = await cache.read(USING, calendarGet("c0"), send);
    (first.methodResponses[0]![1] as { list: unknown[] }).list.push("mutated");
    const second = await cache.read(USING, calendarGet("c1"), send);
    expect((second.methodResponses[0]![1] as { list: unknown[] }).list).toEqual([]);
  });

  it("names back-references by place, so clients with other ids share", async () => {
    const cache = new JmapReadCache({ keepMs: 3_000 });
    const send = vi.fn(async () => answer("a"));
    const queryGet = (q: string, g: string): JmapInvocation[] => [
      ["CalendarEvent/query", { accountId: "alice" }, q],
      ["CalendarEvent/get", { accountId: "alice", "#ids": { resultOf: q, path: "/ids" } }, g],
    ];
    await cache.read(USING, queryGet("a", "b"), send);
    await cache.read(USING, queryGet("x", "y"), send);
    expect(send).toHaveBeenCalledOnce();
  });

  it("keeps an answer for keepMs, then asks again", async () => {
    let time = 0;
    const cache = new JmapReadCache({ keepMs: 3_000, now: () => time });
    const send = vi.fn(async () => answer("c0"));
    await cache.read(USING, calendarGet("c0"), send);
    time = 2_999;
    await cache.read(USING, calendarGet("c0"), send);
    expect(send).toHaveBeenCalledOnce();
    time = 3_000;
    await cache.read(USING, calendarGet("c0"), send);
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("never keeps a failed read", async () => {
    const cache = new JmapReadCache({ keepMs: 3_000 });
    const send = vi
      .fn<() => Promise<JmapResponse>>()
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValue(answer("c0"));
    await expect(cache.read(USING, calendarGet("c0"), send)).rejects.toThrow("offline");
    await cache.read(USING, calendarGet("c0"), send);
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("does not keep a read that was in flight when it was invalidated", async () => {
    const cache = new JmapReadCache({ keepMs: 3_000 });
    const sent = deferred<JmapResponse>();
    const send = vi.fn(() => sent.promise);
    const first = cache.read(USING, calendarGet("c0"), send);
    cache.invalidate();
    sent.resolve(answer("c0"));
    await first;
    send.mockImplementation(async () => answer("c0", "s2"));
    const after = await cache.read(USING, calendarGet("c0"), send);
    expect(send).toHaveBeenCalledTimes(2);
    expect((after.methodResponses[0]![1] as { state: string }).state).toBe("s2");
  });

  it("a write drops only the kept reads that share a capability with it", async () => {
    const cache = new JmapReadCache({ keepMs: 3_000 });
    const chatUsing = [CORE_CAPABILITY, "urn:wgw:jmap:chat"];
    const chatGet: JmapInvocation[] = [
      ["ChatChannel/get", { accountId: "alice", ids: null }, "c0"],
    ];
    const calendarSend = vi.fn(async () => answer("c0"));
    const chatSend = vi.fn(async () => answer("c0"));
    await cache.read(USING, calendarGet("c0"), calendarSend);
    await cache.read(chatUsing, chatGet, chatSend);

    cache.invalidate(chatUsing);
    await cache.read(USING, calendarGet("c0"), calendarSend);
    await cache.read(chatUsing, chatGet, chatSend);
    expect(calendarSend).toHaveBeenCalledOnce();
    expect(chatSend).toHaveBeenCalledTimes(2);

    // A write that names only core could touch anything.
    cache.invalidate([CORE_CAPABILITY]);
    await cache.read(USING, calendarGet("c0"), calendarSend);
    expect(calendarSend).toHaveBeenCalledTimes(2);
  });

  it("a write drops a read in flight of its capability, not of another", async () => {
    const cache = new JmapReadCache({ keepMs: 3_000 });
    const sent = deferred<JmapResponse>();
    const send = vi.fn(() => sent.promise);
    const first = cache.read(USING, calendarGet("c0"), send);
    cache.invalidate([CORE_CAPABILITY, "urn:wgw:jmap:chat"]);
    sent.resolve(answer("c0"));
    await first;
    await cache.read(USING, calendarGet("c0"), send);
    expect(send).toHaveBeenCalledOnce();

    cache.invalidate([CORE_CAPABILITY, CALENDARS_CAPABILITY]);
    send.mockImplementation(async () => answer("c0", "s2"));
    await cache.read(USING, calendarGet("c0"), send);
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("keeps an answer through a push of the state it already holds", async () => {
    const cache = new JmapReadCache({ keepMs: 3_000 });
    const send = vi.fn(async () => answer("c0", "s1"));
    await cache.read(USING, calendarGet("c0"), send);
    cache.applyPush({ alice: { Calendar: "s1", FileNode: "f9" } });
    await cache.read(USING, calendarGet("c0"), send);
    expect(send).toHaveBeenCalledOnce();
  });

  it("drops an answer when a push brings a newer state of its type", async () => {
    const cache = new JmapReadCache({ keepMs: 3_000 });
    const send = vi.fn(async () => answer("c0", "s1"));
    await cache.read(USING, calendarGet("c0"), send);
    cache.applyPush({ alice: { Calendar: "s2" } });
    await cache.read(USING, calendarGet("c0"), send);
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("drops a kept page when another page of the same query has moved on", async () => {
    const cache = new JmapReadCache({ keepMs: 3_000 });
    const page = (position: number, filter = {}): JmapInvocation[] => [
      ["Note/query", { accountId: "alice", filter, position, limit: 2 }, "q"],
    ];
    const queried = (queryState: string): JmapResponse => ({
      methodResponses: [["Note/query", { accountId: "alice", queryState, ids: [] }, "q"]],
      sessionState: "x",
    });
    const send = vi.fn(async () => queried("q1"));
    await cache.read(USING, page(0), send);
    await cache.read(USING, page(0, { notebookId: "b" }), send);
    await cache.read(USING, page(2), async () => queried("q2"));
    await cache.read(USING, page(0), send);
    await cache.read(USING, page(0, { notebookId: "b" }), send);
    // Page 0 is asked again; the other query's page is not touched.
    expect(send).toHaveBeenCalledTimes(3);
  });

  it("drops a kept /get when a newer answer holds another state of its type", async () => {
    const cache = new JmapReadCache({ keepMs: 3_000 });
    const send = vi.fn(async () => answer("c0", "s1"));
    await cache.read(USING, calendarGet("c0"), send);
    await cache.read(
      USING,
      [["Calendar/get", { accountId: "alice", ids: ["one"] }, "c1"]],
      async () => answer("c1", "s2"),
    );
    await cache.read(USING, calendarGet("c0"), send);
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("ignores a push for another account or type", async () => {
    const cache = new JmapReadCache({ keepMs: 3_000 });
    const send = vi.fn(async () => answer("c0", "s1"));
    await cache.read(USING, calendarGet("c0"), send);
    cache.applyPush({ bob: { Calendar: "s2" }, alice: { FileNode: "f2" } });
    await cache.read(USING, calendarGet("c0"), send);
    expect(send).toHaveBeenCalledOnce();
  });

  it("an asker after a push waits for the read in flight and asks again if it is older", async () => {
    const cache = new JmapReadCache({ keepMs: 3_000 });
    const stale = deferred<JmapResponse>();
    const send = vi.fn(() => stale.promise);
    const first = cache.read(USING, calendarGet("c0"), send);
    cache.applyPush({ alice: { Calendar: "s2" } });

    send.mockImplementation(async () => answer("c0", "s2"));
    const second = cache.read(USING, calendarGet("c0"), send);
    const third = cache.read(USING, calendarGet("c0"), send);
    stale.resolve(answer("c0", "s1"));
    expect(((await first).methodResponses[0]![1] as { state: string }).state).toBe("s1");
    // The answer predates the push: both later askers share one new read.
    expect(((await second).methodResponses[0]![1] as { state: string }).state).toBe("s2");
    expect(((await third).methodResponses[0]![1] as { state: string }).state).toBe("s2");
    expect(send).toHaveBeenCalledTimes(2);
    await cache.read(USING, calendarGet("c0"), send);
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("an asker after a push uses the read in flight when its answer holds the pushed state", async () => {
    const cache = new JmapReadCache({ keepMs: 3_000 });
    const sent = deferred<JmapResponse>();
    const send = vi.fn(() => sent.promise);
    const first = cache.read(USING, calendarGet("c0"), send);
    cache.applyPush({ alice: { Calendar: "s2" } });
    const second = cache.read(USING, calendarGet("c0"), send);
    sent.resolve(answer("c0", "s2"));
    await Promise.all([first, second]);
    expect(send).toHaveBeenCalledOnce();
  });

  it("a write drops a read in flight that a later asker joined after a push", async () => {
    const cache = new JmapReadCache({ keepMs: 3_000 });
    const sent = deferred<JmapResponse>();
    const send = vi.fn(() => sent.promise);
    const first = cache.read(USING, calendarGet("c0"), send);
    cache.applyPush({ alice: { Calendar: "s1" } });
    cache.invalidate(USING);
    sent.resolve(answer("c0", "s1"));
    await first;
    send.mockImplementation(async () => answer("c0", "s3"));
    await cache.read(USING, calendarGet("c0"), send);
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("keeps a read in flight through a push when its answer already holds the pushed state", async () => {
    const cache = new JmapReadCache({ keepMs: 3_000 });
    const sent = deferred<JmapResponse>();
    const send = vi.fn(() => sent.promise);
    const first = cache.read(USING, calendarGet("c0"), send);
    cache.applyPush({ alice: { Calendar: "s1" } });
    sent.resolve(answer("c0", "s1"));
    await first;
    await cache.read(USING, calendarGet("c0"), send);
    expect(send).toHaveBeenCalledOnce();
  });
});

describe("JmapClient with a shared session and read cache", () => {
  const session = {
    capabilities: { [CORE_CAPABILITY]: {}, [CALENDARS_CAPABILITY]: {} },
    accounts: {},
    primaryAccounts: { [CALENDARS_CAPABILITY]: "alice" },
    username: "alice",
    apiUrl: "/jmap/api",
    downloadUrl: "/jmap/download",
    uploadUrl: "/jmap/upload",
    eventSourceUrl: "/jmap/events",
    state: "s1",
  } as unknown as JmapSession;

  function setup() {
    const posted: string[][] = [];
    const fetchImpl = vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as { methodCalls: JmapInvocation[] };
      posted.push(body.methodCalls.map(([name]) => name));
      return new Response(
        JSON.stringify({
          methodResponses: body.methodCalls.map(([name, , id]) => [
            name,
            { accountId: "alice", state: "c1", list: [] },
            id,
          ]),
          sessionState: "s1",
        }),
      );
    });
    const loadSession = vi.fn(async () => structuredClone(session));
    const readCache = new JmapReadCache({ keepMs: 3_000 });
    const client = () =>
      new JmapClient({ sessionUrl: "/jmap/session", fetch: fetchImpl, loadSession, readCache });
    return { posted, loadSession, client, fetchImpl };
  }

  it("sends an identical read of two clients once, and connects without its own session GET", async () => {
    const { posted, loadSession, client } = setup();
    const [a, b] = [client(), client()];
    await Promise.all([a.connect(), b.connect()]);
    await Promise.all([
      a.call("Calendar/get", { accountId: "alice", ids: null }, [CALENDARS_CAPABILITY]),
      b.call("Calendar/get", { accountId: "alice", ids: null }, [CALENDARS_CAPABILITY]),
    ]);
    expect(loadSession).toHaveBeenCalledTimes(2);
    expect(posted).toEqual([["Calendar/get"]]);
  });

  it("sends a write through and drops the kept read", async () => {
    const { posted, client } = setup();
    const a = client();
    await a.connect();
    const get = () =>
      a.call("Calendar/get", { accountId: "alice", ids: null }, [CALENDARS_CAPABILITY]);
    await get();
    await a.call("Calendar/set", { accountId: "alice", create: {} }, [CALENDARS_CAPABILITY]);
    await get();
    expect(posted).toEqual([["Calendar/get"], ["Calendar/set"], ["Calendar/get"]]);
  });

  it("shares a read with headers only with a read with the same headers, and sends them", async () => {
    const { posted, client, fetchImpl } = setup();
    const [a, b] = [client(), client()];
    await Promise.all([a.connect(), b.connect()]);
    const calls: JmapInvocation[] = [["Calendar/get", { accountId: "alice", ids: null }, "c0"]];
    const using = [CORE_CAPABILITY, CALENDARS_CAPABILITY];
    const background = { headers: { "X-Traffic-Class": "background" } };
    await a.request(calls, using);
    await Promise.all([a.request(calls, using, background), b.request(calls, using, background)]);
    expect(posted).toEqual([["Calendar/get"], ["Calendar/get"]]);
    const init = fetchImpl.mock.calls[1]?.[1] as RequestInit;
    expect((init.headers as Record<string, string>)["X-Traffic-Class"]).toBe("background");
  });
});
