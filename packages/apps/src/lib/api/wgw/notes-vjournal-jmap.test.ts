import { beforeEach, describe, expect, it, vi } from "vitest";
import { resetNotesJmapClientForTests } from "@/lib/api/wgw/notes-jmap";
import {
  createNote,
  createNotebook,
  deleteNote,
  deleteNotebook,
  getNote,
  listNotebookChanges,
  openNotesLists,
  patchNote,
  patchNotebook,
  pullNoteChanges,
  starNote,
} from "@/lib/api/wgw/notes-vjournal";

type Call = [name: string, args: Record<string, unknown>, id: string];

const wgwFetch = vi.fn();
const wake = vi.fn();

vi.mock("@/lib/api/wgw/http", () => ({
  wgwApiBaseUrl: () => "/api/v1",
  wgwFetch: (...args: unknown[]) => wgwFetch(...args),
  wgwFetchPrincipal: vi.fn(),
  wgwSettingsStateRead: { read: vi.fn() },
  wgwIsGuestSession: () => false,
  wgwGuestSharePath: () => null,
  wgwSignedInUsername: () => "bob",
}));

vi.mock("@/lib/offline/core/collection-check-now", () => ({
  cachedCollectionAudience: (_kind: string, ids: string[]) => ({ ids }),
  cachedItemAudience: (_kind: string, id: string) => ({ id }),
  wakeAfterCollectionWrite: (...args: unknown[]) => wake(...args),
}));

const NOTES = "urn:wgw:jmap:notes";
const session = {
  capabilities: {
    "urn:ietf:params:jmap:core": { maxObjectsInGet: 500, maxCallsInRequest: 16 },
    [NOTES]: {},
  },
  accounts: { bob: { name: "bob", isPersonal: true, isReadOnly: false, accountCapabilities: {} } },
  primaryAccounts: { [NOTES]: "bob" },
  apiUrl: "/api/v1/jmap",
  state: "s1",
};

/** Every JMAP request the code under test sent, as its method calls. */
let sent: Call[][] = [];
let answer: (calls: Call[]) => Call[] = () => [];

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

const note = (extra: Record<string, unknown> = {}) => ({
  id: "n-1",
  notebookId: "notes-general",
  title: "Hello",
  body: "Body",
  categories: [],
  etag: '"2"',
  starred: false,
  ...extra,
});

beforeEach(() => {
  resetNotesJmapClientForTests();
  sent = [];
  wake.mockReset();
  wgwFetch.mockReset();
  wgwFetch.mockImplementation(async (path: string, init?: RequestInit) => {
    if (path === "/jmap/session") return json(session);
    const calls = (JSON.parse(String(init?.body)) as { methodCalls: Call[] }).methodCalls;
    sent.push(calls);
    return json({ methodResponses: answer(calls), sessionState: "s1" });
  });
});

describe("notes writes over JMAP", () => {
  it("creates with the star and the client UID in one Note/set", async () => {
    answer = ([[, , id]]) => [
      ["Note/set", { newState: "a", created: { c0: note({ id: "u-1", starred: true }) } }, id],
    ];

    const created = await createNote({
      notebookId: "notes-general",
      title: "Hello",
      starred: true,
      uid: "u-1",
    });

    expect(sent).toHaveLength(1);
    expect(sent[0]![0]![0]).toBe("Note/set");
    expect(sent[0]![0]![1]).toEqual({
      accountId: "bob",
      create: { c0: { notebookId: "notes-general", title: "Hello", starred: true, uid: "u-1" } },
    });
    expect(created).toMatchObject({ id: "u-1", starred: true, etag: '"2"' });
    expect(wake).toHaveBeenCalledWith([{ ids: ["notes-general"] }]);
  });

  it("patches with wgw:ifMatch and reads the note back in the same request", async () => {
    answer = ([[, , setId], [, , getId]]) => [
      ["Note/set", { newState: "b", updated: { "n-1": null } }, setId],
      [
        "Note/get",
        { state: "b", list: [note({ title: "New", etag: '"3"' })], notFound: [] },
        getId,
      ],
    ];

    const patched = await patchNote(
      "n-1",
      { title: "New", notebookId: "notes-work" },
      { ifMatch: '"2"' },
    );

    expect(sent).toHaveLength(1);
    const [[setName, setArgs], [getName, getArgs]] = sent[0]!;
    expect(setName).toBe("Note/set");
    expect(setArgs).toEqual({
      accountId: "bob",
      update: { "n-1": { title: "New", notebookId: "notes-work" } },
      "wgw:ifMatch": { "n-1": '"2"' },
    });
    expect(getName).toBe("Note/get");
    expect(getArgs).toEqual({ accountId: "bob", ids: ["n-1"] });
    expect(patched).toMatchObject({ title: "New", etag: '"3"' });
  });

  it("turns a stale etag into a 412, as the REST PATCH did", async () => {
    answer = ([[, , setId], [, , getId]]) => [
      [
        "Note/set",
        {
          newState: "b",
          notUpdated: { "n-1": { type: "wgw:etagMismatch", "wgw:etag": '"9"' } },
        },
        setId,
      ],
      ["Note/get", { state: "b", list: [note()], notFound: [] }, getId],
    ];

    await expect(patchNote("n-1", { title: "Lost" }, { ifMatch: '"2"' })).rejects.toMatchObject({
      status: 412,
      code: "precondition_failed",
    });
  });

  it.each([
    ["notFound", 404, "not_found"],
    ["forbidden", 403, "forbidden"],
    ["wgw:noteArchived", 409, "note_archived"],
  ])("maps the SetError %s to %i %s", async (type, status, code) => {
    answer = ([[, , id]]) => [
      ["Note/set", { newState: "b", notDestroyed: { "n-1": { type } } }, id],
    ];

    await expect(deleteNote("n-1", { ifMatch: '"2"' })).rejects.toMatchObject({ status, code });
    expect(sent[0]![0]![1]).toEqual({
      accountId: "bob",
      destroy: ["n-1"],
      "wgw:ifMatch": { "n-1": '"2"' },
    });
  });

  it("stars without an etag, as the caller's own flag", async () => {
    answer = ([[, , setId], [, , getId]]) => [
      ["Note/set", { newState: "b", updated: { "n-1": null } }, setId],
      ["Note/get", { state: "b", list: [note({ starred: true })], notFound: [] }, getId],
    ];

    const starred = await starNote("n-1");

    expect(sent[0]![0]![1]).toEqual({ accountId: "bob", update: { "n-1": { starred: true } } });
    expect(starred.starred).toBe(true);
  });

  it("keeps an offline failure as it is, for the outbox", async () => {
    answer = () => [];
    await getNote("n-1").catch(() => undefined); // connects
    wgwFetch.mockRejectedValueOnce(new TypeError("Failed to fetch"));

    await expect(patchNote("n-1", { title: "x" }, { ifMatch: '"2"' })).rejects.toBeInstanceOf(
      TypeError,
    );
  });

  it("answers a missing note with 404 not_found", async () => {
    answer = ([[, , id]]) => [["Note/get", { state: "a", list: [], notFound: ["n-1"] }, id]];

    await expect(getNote("n-1")).rejects.toMatchObject({ status: 404, code: "not_found" });
  });
});

describe("notebook writes over JMAP", () => {
  it("creates, renames and reads the notebook back", async () => {
    answer = ([[name, , setId], get]) =>
      name === "Notebook/set" && get
        ? [
            ["Notebook/set", { newState: "b", updated: { nb: null } }, setId],
            [
              "Notebook/get",
              { state: "b", list: [{ id: "nb", name: "Renamed" }], notFound: [] },
              get[2],
            ],
          ]
        : [["Notebook/set", { newState: "a", created: { n0: { id: "nb", name: "Mine" } } }, setId]];

    expect(await createNotebook({ name: "Mine", groupSlug: "eng" })).toMatchObject({ id: "nb" });
    expect(sent[0]![0]![1]).toEqual({
      accountId: "bob",
      create: { n0: { name: "Mine", groupSlug: "eng" } },
    });

    expect(await patchNotebook("nb", { name: "Renamed" })).toMatchObject({ name: "Renamed" });
    expect(sent[1]![0]![1]).toEqual({ accountId: "bob", update: { nb: { name: "Renamed" } } });
  });

  it("deletes with its notes, or moves them first with wgw:moveNotesTo", async () => {
    answer = ([[, , id]]) => [["Notebook/set", { newState: "b", destroyed: ["nb"] }, id]];

    await deleteNotebook("nb", { onDestroyRemoveContents: true });
    await deleteNotebook("nb", { moveNotesTo: "notes-general" });

    expect(sent[0]![0]![1]).toEqual({
      accountId: "bob",
      destroy: ["nb"],
      onDestroyRemoveContents: true,
    });
    expect(sent[1]![0]![1]).toEqual({
      accountId: "bob",
      destroy: ["nb"],
      "wgw:moveNotesTo": "notes-general",
    });
  });

  it("maps notebookHasContents and alreadyExists to the old 409 codes", async () => {
    answer = ([[, , id]]) => [
      [
        "Notebook/set",
        { newState: "b", notDestroyed: { nb: { type: "notebookHasContents" } } },
        id,
      ],
    ];
    await expect(deleteNotebook("nb")).rejects.toMatchObject({
      status: 409,
      code: "notebookHasContents",
    });

    answer = ([[, , id]]) => [
      ["Notebook/set", { newState: "b", notDestroyed: { nb: { type: "alreadyExists" } } }, id],
    ];
    await expect(deleteNotebook("nb", { moveNotesTo: "x" })).rejects.toMatchObject({
      status: 409,
      code: "alreadyExists",
    });
  });
});

describe("notes reads over JMAP", () => {
  it("lists every notebook as created when there is no state yet", async () => {
    answer = ([[, , id]]) => [
      [
        "Notebook/get",
        {
          state: "nb-1",
          list: [
            { id: "a", name: "A" },
            { id: "b", name: "B" },
          ],
          notFound: [],
        },
        id,
      ],
    ];

    expect(await listNotebookChanges(null)).toMatchObject({
      newState: "nb-1",
      created: ["a", "b"],
    });
  });

  it("pulls note changes and the changed notes in one request", async () => {
    answer = ([[, , changesId], [, , createdId], [, , updatedId]]) => [
      [
        "Note/changes",
        { oldState: "s0", newState: "s1", created: ["n-2"], updated: ["n-1"], destroyed: ["n-3"] },
        changesId,
      ],
      ["Note/get", { state: "s1", list: [note({ id: "n-2" })], notFound: [] }, createdId],
      ["Note/get", { state: "s1", list: [note()], notFound: [] }, updatedId],
    ];

    const pulled = await pullNoteChanges("s0");

    expect(sent).toHaveLength(1);
    expect(sent[0]!.map(([name]) => name)).toEqual(["Note/changes", "Note/get", "Note/get"]);
    expect(sent[0]![1]![1]).toMatchObject({ "#ids": { name: "Note/changes", path: "/created" } });
    expect(pulled.delta).toMatchObject({ newState: "s1", destroyed: ["n-3"] });
    expect(pulled.notes.map((row) => row.id)).toEqual(["n-2", "n-1"]);
  });

  it("passes cannotCalculateChanges on as its code, so inbound lists in full", async () => {
    answer = ([[, , id]]) => [["error", { type: "cannotCalculateChanges" }, id]];

    await expect(pullNoteChanges("old")).rejects.toMatchObject({ code: "cannotCalculateChanges" });
  });
});

describe("opening Notes over JMAP", () => {
  /** Answers a lists request: notebooks, then the page of `ids` the query asks for. */
  function listsServer(allIds: string[], queryState = () => "q1") {
    return (calls: Call[]): Call[] =>
      calls.map(([name, args, id]) => {
        if (name === "Notebook/get") {
          return [name, { state: "nb1", list: [{ id: "notes-general" }, { id: "group-x" }] }, id];
        }
        if (name === "Note/query") {
          const position = Number(args.position ?? 0);
          const limit = Number(args.limit);
          const ids = allIds.slice(position, position + limit);
          return [name, { queryState: queryState(), ids, position, total: allIds.length }, id];
        }
        // Note/get by back-reference: the server resolves `#ids`; here, the last query's page.
        const query = calls.find(([n]) => n === "Note/query")!;
        const position = Number(query[1].position ?? 0);
        const page = allIds.slice(position, position + Number(query[1].limit));
        return [name, { state: "n1", list: page.map((noteId) => note({ id: noteId })) }, id];
      });
  }

  it("reads every notebook and note in one request, whatever the number of notebooks", async () => {
    answer = listsServer(["a", "b", "c"]);

    const lists = await openNotesLists();

    expect(sent).toHaveLength(1);
    expect(sent[0]!.map(([name]) => name)).toEqual(["Notebook/get", "Note/query", "Note/get"]);
    expect(sent[0]![1]![1]).toMatchObject({ position: 0, limit: 500, calculateTotal: true });
    expect(sent[0]![2]![1]).toMatchObject({
      "#ids": { resultOf: sent[0]![1]![2], name: "Note/query", path: "/ids" },
    });
    expect(lists.notebooks.map((n) => n.id)).toEqual(["notes-general", "group-x"]);
    expect(lists.notes.map((n) => n.id)).toEqual(["a", "b", "c"]);
  });

  it("asks for one page at a time past the first", async () => {
    const ids = Array.from({ length: 1200 }, (_, i) => `n${i}`);
    answer = listsServer(ids);

    const lists = await openNotesLists();

    expect(sent).toHaveLength(3);
    expect(sent.map((calls) => calls.find(([n]) => n === "Note/query")![1].position)).toEqual([
      0, 500, 1000,
    ]);
    expect(sent.slice(1).every((calls) => !calls.some(([n]) => n === "Notebook/get"))).toBe(true);
    expect(lists.notes).toHaveLength(1200);
  });

  it("starts again when the notes change between pages", async () => {
    const ids = Array.from({ length: 600 }, (_, i) => `n${i}`);
    const states = ["q1", "q2", "q2", "q2"];
    answer = listsServer(ids, () => states.shift() ?? "q2");

    const lists = await openNotesLists();

    // First listing: page 1 at q1, page 2 at q2 (moved). Second listing: page 1
    // asked again at q2; page 2 at q2 is the answer just heard, reused by the
    // tab's read cache.
    expect(sent).toHaveLength(3);
    expect(sent[2]!.map(([name]) => name)).toEqual(["Notebook/get", "Note/query", "Note/get"]);
    expect(lists.notes).toHaveLength(600);
  });
});
