import { beforeEach, describe, expect, it, vi } from "vitest";
import { wgwFetch } from "@/lib/api/wgw/http";
import { resetThreadsJmapClientForTests } from "@/lib/api/wgw/threads-jmap";
import {
  createFakeThreadsJmap,
  fakeEntry,
  type FakeThreadsJmap,
} from "@/lib/jmap-client/threads/mock/fake-threads-jmap";
import { wakeAfterWrite } from "@/lib/live/wake/wake-after-write";
import { DocsThreadsRequestError } from "./docs-threads-errors";
import { createDocsThreadsLiveClient } from "./docs-threads-live";

vi.mock("@/lib/api/wgw/http", () => ({
  wgwFetch: vi.fn(),
  wgwApiBaseUrl: () => "/api/v1",
  wgwIsGuestSession: () => false,
  wgwGuestSharePath: () => null,
  wgwSignedInUsername: () => "ada",
}));
vi.mock("@/lib/live/wake/wake-after-write", () => ({ wakeAfterWrite: vi.fn() }));
vi.mock("@/lib/live/wake/wake-targets", () => ({
  documentWakeTargets: vi.fn((path: string) => [path]),
}));

const PATH = "/users/bob/docs/plan.md";
const doc = (overrides: Parameters<typeof fakeEntry>[0]) =>
  fakeEntry({ subjectType: "file", subjectId: PATH, ...overrides });
const root = (id: string, extra: Partial<Parameters<typeof fakeEntry>[0]> = {}) =>
  doc({
    id,
    anchorText: "Plan",
    anchorFrom: 0,
    anchorTo: 4,
    resolved: false,
    archived: false,
    ...extra,
  });

let server: FakeThreadsJmap;
const client = createDocsThreadsLiveClient();

beforeEach(() => {
  resetThreadsJmapClientForTests();
  vi.mocked(wakeAfterWrite).mockClear();
  server = createFakeThreadsJmap();
  vi.mocked(wgwFetch).mockImplementation((path, init) => server.fetch(path, init));
});

describe("createDocsThreadsLiveClient over ThreadEntry (#3224)", () => {
  it("lists a document's threads assembled from root and reply entries", async () => {
    server.seed([
      root("T1", { reactions: [{ emoji: "👍", authors: ["ada"] }] }),
      doc({
        id: "R1",
        kind: "reply",
        parentId: "T1",
        body: "Agreed",
        author: { username: "ada", displayName: "Ada" },
      }),
      root("T2", { kind: "suggestion", changeId: "chg-1", archived: true }),
    ]);

    const threads = await client.list(PATH);

    expect(threads).toEqual([
      {
        id: "T1",
        kind: "comment",
        path: PATH,
        changeId: null,
        anchorText: "Plan",
        anchorFrom: 0,
        anchorTo: 4,
        anchorOccurrence: null,
        createdAt: "2026-12-28T10:00:00Z",
        createdBy: { id: "bob", name: "Bob" },
        resolved: false,
        archived: false,
        messages: [
          {
            id: "T1",
            body: "Hello",
            createdAt: "2026-12-28T10:00:00Z",
            author: { id: "bob", name: "Bob" },
          },
          {
            id: "R1",
            body: "Agreed",
            createdAt: "2026-12-28T10:00:00Z",
            author: { id: "ada", name: "Ada" },
          },
        ],
        reactions: [{ emoji: "👍", userIds: ["ada"] }],
      },
      expect.objectContaining({ id: "T2", kind: "suggestion", changeId: "chg-1", archived: true }),
    ]);
    expect(server.requests).toHaveLength(1);
    expect(server.calls[0][1].filter).toEqual({ subjectType: "file", subjectId: PATH });
  });

  it("walks every window of a long thread list", async () => {
    server.seed(Array.from({ length: 205 }, (_, i) => root(`T${String(i).padStart(3, "0")}`)));

    expect(await client.list(PATH)).toHaveLength(205);
    expect(server.requests).toHaveLength(2);
  });

  it("creates a thread and reads it back in the same request", async () => {
    const thread = await client.create(PATH, {
      id: "N1",
      kind: "comment",
      body: "First",
      anchorText: "Plan",
      anchorFrom: 0,
      anchorTo: 4,
    });

    expect(thread).toMatchObject({ id: "N1", kind: "comment", messages: [{ body: "First" }] });
    expect(server.requests).toHaveLength(1);
    expect(server.requests[0].map(([name]) => name)).toEqual([
      "ThreadEntry/set",
      "ThreadEntry/query",
      "ThreadEntry/get",
    ]);
    expect(server.calls[0][1].create).toEqual({
      N1: {
        subjectType: "file",
        subjectId: PATH,
        kind: "comment",
        body: "First",
        anchorText: "Plan",
        anchorFrom: 0,
        anchorTo: 4,
      },
    });
    expect(server.calls[1][1].filter).toEqual({
      subjectType: "file",
      subjectId: PATH,
      rootId: "N1",
    });
    expect(wakeAfterWrite).toHaveBeenCalledWith([PATH]);
  });

  it("answers the existing root when a suggestion create lands on it", async () => {
    server.seed([root("S0", { kind: "suggestion", changeId: "chg-9" })]);
    server.suggestionRoot("chg-9", "S0");

    const thread = await client.create(PATH, {
      id: "S1",
      kind: "suggestion",
      body: "",
      changeId: "chg-9",
    });

    expect(thread.id).toBe("S0");
    expect(server.requests).toHaveLength(2);
  });

  it("replies, reacts and patches with the whole thread back", async () => {
    server.seed([root("T1")]);

    const replied = await client.reply(PATH, "T1", { id: "R2", body: "Yes" });
    expect(replied.messages.map((message) => message.id)).toEqual(["T1", "R2"]);
    expect(server.calls.at(-3)?.[1].create).toEqual({
      R2: { subjectType: "file", subjectId: PATH, parentId: "T1", body: "Yes" },
    });

    const reacted = await client.react(PATH, "T1", "🎉");
    expect(reacted.reactions).toEqual([{ emoji: "🎉", userIds: ["bob"] }]);

    const resolved = await client.patch(PATH, "T1", { resolved: true });
    expect(resolved.resolved).toBe(true);
    expect(server.requests).toHaveLength(3);
    expect(wakeAfterWrite).toHaveBeenCalledTimes(3);
  });

  it("reads a reply's thread to its end when it is longer than one query page", async () => {
    const replies = Array.from({ length: 520 }, (_, i) =>
      doc({ id: `R${String(i).padStart(3, "0")}`, parentId: "T1", body: `r${i}` }),
    );
    server.seed([root("T1"), ...replies]);

    const replied = await client.reply(PATH, "T1", { id: "R999", body: "Last" });

    expect(replied.messages).toHaveLength(522);
    expect(replied.messages.at(-1)).toMatchObject({ id: "R999", body: "Last" });
  });

  it("turns a refused write into a DocsThreadsRequestError with the REST status", async () => {
    server.seed([root("T1")]);
    server.refuse("T1", { type: "forbidden" });

    const error = await client.patch(PATH, "T1", { resolved: true }).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(DocsThreadsRequestError);
    expect(error).toMatchObject({ status: 403, code: "forbidden" });
    expect(wakeAfterWrite).not.toHaveBeenCalled();
  });

  it("answers 404 for a document the caller cannot read", async () => {
    server.failMethod("ThreadEntry/query", "forbidden");

    await expect(client.list(PATH)).rejects.toMatchObject({ status: 404, code: "not_found" });
  });

  it("reports changes since a state from queryChanges", async () => {
    server.seed([root("T1")]);
    const start = await client.changes(PATH, null);
    expect(start).toMatchObject({ created: [], updated: [], destroyed: [] });

    await client.reply(PATH, "T1", { id: "R3", body: "Later" });
    const changes = await client.changes(PATH, start.newState);

    expect(changes).toEqual({
      oldState: start.newState,
      newState: expect.any(String),
      created: [],
      updated: ["R3"],
      destroyed: [],
      hasMoreChanges: false,
    });
    expect(server.calls.at(-1)?.[0]).toBe("ThreadEntry/queryChanges");
  });

  it("marks an expired state so the feed starts over", async () => {
    server.failMethod("ThreadEntry/queryChanges", "cannotCalculateChanges");

    await expect(client.changes(PATH, "old")).rejects.toMatchObject({
      status: 400,
      code: "cannotCalculateChanges",
    });
  });
});
