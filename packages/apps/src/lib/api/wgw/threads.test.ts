import { beforeEach, describe, expect, it, vi } from "vitest";
import { wgwFetch } from "@/lib/api/wgw/http";
import { liveThreadClient, THREAD_PAGE_SIZE } from "@/lib/api/wgw/threads";
import { resetThreadsJmapClientForTests } from "@/lib/api/wgw/threads-jmap";
import {
  createFakeThreadsJmap,
  fakeEntry,
  type FakeThreadsJmap,
} from "@/lib/jmap-client/threads/mock/fake-threads-jmap";
import { ThreadRequestError } from "@/lib/models/thread-types";
import { wakeAfterCollectionWrite } from "@/lib/offline/core/collection-check-now";

vi.mock("@/lib/api/wgw/http", () => ({
  wgwFetch: vi.fn(),
  wgwApiBaseUrl: () => "/api/v1",
  wgwIsGuestSession: () => false,
  wgwGuestSharePath: () => null,
  wgwSignedInUsername: () => "ada",
}));
vi.mock("@/lib/offline/core/collection-check-now", () => ({
  cachedCollectionAudience: vi.fn((_kind: string, ids: string[]) => ({ ids })),
  cachedItemAudience: vi.fn(() => null),
  wakeAfterCollectionWrite: vi.fn(),
}));

const TASK = { type: "task", id: "t1" };
const ULID = (n: number) => `01JTHREAD0000000000000000${n}`;

let server: FakeThreadsJmap;

beforeEach(() => {
  resetThreadsJmapClientForTests();
  vi.mocked(wakeAfterCollectionWrite).mockClear();
  server = createFakeThreadsJmap();
  vi.mocked(wgwFetch).mockImplementation((path, init) => server.fetch(path, init));
});

async function rejection(call: () => Promise<unknown>): Promise<ThreadRequestError> {
  try {
    await call();
  } catch (error) {
    if (error instanceof ThreadRequestError) return error;
    throw error;
  }
  throw new Error("expected the call to reject");
}

describe("liveThreadClient over ThreadEntry (#3224)", () => {
  it("lists a thread with one query and a #ids get, in the panel's entry shape", async () => {
    server.seed([
      fakeEntry({ id: ULID(1) }),
      fakeEntry({ id: ULID(2), kind: "reply", parentId: ULID(1) }),
    ]);

    const page = await liveThreadClient.list(TASK);

    expect(page.list.map((entry) => entry.id)).toEqual([ULID(1), ULID(2)]);
    expect(page.list[0]).not.toHaveProperty("subjectType");
    expect(page.list[0]).not.toHaveProperty("anchorText");
    expect(page).toMatchObject({ nextCursor: null, canPost: true });
    expect(page.state).toMatch(/^\d+$/);
    expect(server.requests).toHaveLength(1);
    const [query, get] = server.requests[0];
    expect(query[0]).toBe("ThreadEntry/query");
    expect(query[1]).toMatchObject({
      accountId: "bob",
      filter: { subjectType: "task", subjectId: "t1" },
      limit: THREAD_PAGE_SIZE,
    });
    expect(get[0]).toBe("ThreadEntry/get");
    expect(get[1]["#ids"]).toMatchObject({ name: "ThreadEntry/query", path: "/ids" });
  });

  it("pages on with the last id as cursor while entries remain", async () => {
    server.seed(
      Array.from({ length: THREAD_PAGE_SIZE + 2 }, (_, i) =>
        fakeEntry({ id: `E${String(i).padStart(4, "0")}`, createdAt: `2026-12-28T10:${i}` }),
      ),
    );

    const first = await liveThreadClient.list(TASK);
    expect(first.list).toHaveLength(THREAD_PAGE_SIZE);
    expect(first.nextCursor).toBe(first.list[THREAD_PAGE_SIZE - 1].id);

    const second = await liveThreadClient.list(TASK, first.nextCursor);
    expect(second.list).toHaveLength(2);
    expect(second.nextCursor).toBeNull();
    expect(server.calls.at(-2)?.[1]).toMatchObject({ anchor: first.nextCursor, anchorOffset: 1 });
  });

  it("answers 404 for a subject the caller cannot see (query forbidden)", async () => {
    server.failMethod("ThreadEntry/query", "forbidden");

    const error = await rejection(() => liveThreadClient.list(TASK));

    expect(error.status).toBe(404);
    expect(error.code).toBe("not_found");
  });

  it("posts with the client ULID as creation id and wakes the task's list", async () => {
    const entry = await liveThreadClient.post(TASK, {
      id: ULID(3),
      body: "Hi @ada",
      scopeId: "list-1",
      mentions: [{ id: "ada" }],
    });

    expect(entry).toMatchObject({ id: ULID(3), kind: "comment", body: "Hi @ada" });
    const [name, args] = server.calls[0];
    expect(name).toBe("ThreadEntry/set");
    expect(args.create).toEqual({
      [ULID(3)]: {
        subjectType: "task",
        subjectId: "t1",
        body: "Hi @ada",
        scopeId: "list-1",
        mentions: [{ id: "ada" }],
      },
    });
    expect(wakeAfterCollectionWrite).toHaveBeenCalledWith([{ ids: ["list-1"] }]);
  });

  it.each([
    [{ type: "wgw:subjectMoved" }, 409, "subject_moved"],
    [{ type: "wgw:alreadyStored" }, 409, "already_stored"],
    [{ type: "wgw:threadFull" }, 409, "thread_full"],
    [{ type: "forbidden" }, 403, "forbidden"],
    [{ type: "notFound" }, 404, "not_found"],
  ])("turns the SetError %o into %i %s", async (setError, status, code) => {
    server.refuse(ULID(4), setError);

    const error = await rejection(() => liveThreadClient.post(TASK, { id: ULID(4), body: "x" }));

    expect(error).toMatchObject({ status, code, name: "ThreadRequestError" });
    expect(wakeAfterCollectionWrite).not.toHaveBeenCalled();
  });

  it("edits and reacts with ThreadEntry/set update, answering the whole entry", async () => {
    server.seed([fakeEntry({ id: ULID(5) })]);

    expect(await liveThreadClient.edit(TASK, ULID(5), "Changed")).toMatchObject({
      body: "Changed",
    });
    const reacted = await liveThreadClient.react(TASK, ULID(5), "👍");

    expect(reacted.reactions).toEqual([{ emoji: "👍", authors: ["bob"] }]);
    expect(server.calls.map(([, args]) => args.update)).toEqual([
      { [ULID(5)]: { body: "Changed" } },
      { [ULID(5)]: { toggleReaction: "👍" } },
    ]);
  });

  it("removes with a destroy and reads the tombstone back in the same request", async () => {
    server.seed([fakeEntry({ id: ULID(6) })]);

    const tombstone = await liveThreadClient.remove(TASK, ULID(6));

    expect(tombstone).toMatchObject({ id: ULID(6), body: null });
    expect(tombstone.deletedAt).not.toBeNull();
    expect(server.requests).toHaveLength(1);
    expect(server.requests[0].map(([name]) => name)).toEqual([
      "ThreadEntry/set",
      "ThreadEntry/get",
    ]);
  });

  it("reports changes from queryChanges in the REST shape", async () => {
    server.seed([fakeEntry({ id: ULID(7) })]);
    const { state } = await liveThreadClient.list(TASK);
    await liveThreadClient.edit(TASK, ULID(7), "Again");

    const changes = await liveThreadClient.changes(TASK, state);

    expect(changes).toEqual({
      oldState: state,
      newState: expect.any(String),
      changed: [ULID(7)],
      removed: [],
      hasMoreChanges: false,
    });
  });

  it("keeps cannotCalculateChanges as a 400 with its code", async () => {
    server.failMethod("ThreadEntry/queryChanges", "cannotCalculateChanges");

    const error = await rejection(() => liveThreadClient.changes(TASK, "stale"));

    expect(error).toMatchObject({ status: 400, code: "cannotCalculateChanges" });
  });

  it("passes a request that never got an answer on as it is", async () => {
    await liveThreadClient.list(TASK);
    vi.mocked(wgwFetch).mockRejectedValueOnce(new TypeError("Failed to fetch"));

    // Another task: the same list again within a moment is the tab's kept read.
    await expect(liveThreadClient.list({ type: "task", id: "t2" })).rejects.toBeInstanceOf(
      TypeError,
    );
  });
});
