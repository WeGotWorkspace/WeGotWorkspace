// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createWgwProjectOperations } from "@/lib/api/wgw/projects";
import { ACCOUNT_READ_MAX_AGE_MS, createAccountReads } from "@/lib/api/wgw/shared-account-read";
import { WgwRequestError } from "@/lib/api/wgw/request-error";
import { resetCrossTabLockForTests } from "@/lib/cross-tab/cross-tab-lock";

const wgwFetch = vi.hoisted(() => vi.fn());

vi.mock("@/lib/api/wgw/http", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/wgw/http")>()),
  wgwFetch,
}));

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

type Call = [string, Record<string, unknown>, string];

/** A Projects JMAP server in memory: `answer` gives each method's arguments. */
let answer: (
  name: string,
  args: Record<string, unknown>,
) => Record<string, unknown> | ["error", Record<string, unknown>];
/** Every request, as the method names of one `/jmap` batch joined by `+`. */
let sent: string[] = [];
let calls: Call[] = [];
/** The Teams `UserSettings/get` (JMAP, #3221) answers with. */
let groups: unknown[] = [];

function serve(path: string, init?: RequestInit): Response {
  expect(path).toBe("/jmap");
  const body = JSON.parse(String(init?.body)) as { using: string[]; methodCalls: Call[] };
  if (body.methodCalls[0]?.[0] === "UserSettings/get") {
    sent.push("UserSettings/get");
    return json({
      methodResponses: [
        [
          "UserSettings/get",
          { state: "u1", list: [{ id: "singleton", username: who, groups }] },
          body.methodCalls[0][2],
        ],
      ],
    });
  }
  expect(body.using).toContain("urn:wgw:jmap:projects");
  sent.push(body.methodCalls.map(([name]) => name).join("+"));
  calls.push(...body.methodCalls);
  return json({
    methodResponses: body.methodCalls.map(([name, args, id]) => {
      expect(args.accountId).toBe(who);
      const result = answer(name, args);
      return Array.isArray(result) ? [result[0], result[1], id] : [name, result, id];
    }),
  });
}

const project = (id: string, archived = false) => ({ id, teamSlug: "design", archived });

/** Active list `p1` at state `S1`, unless a test says otherwise. */
function defaultAnswer(name: string, args: Record<string, unknown>) {
  if (name === "Project/query") {
    const archived = (args.filter as { archived?: boolean }).archived;
    return { ids: archived ? ["a1"] : ["p1"], total: 1, position: 0 };
  }
  if (name === "Project/get") {
    return { state: "S1", list: [project("p1")], notFound: [] };
  }
  if (name === "Project/changes") {
    return { oldState: args.sinceState, newState: "S1", created: [], updated: [], destroyed: [] };
  }
  if (name === "Project/set") {
    const update = (args.update ?? {}) as Record<string, object>;
    return {
      created: args.create ? { p: project("p2") } : {},
      updated: Object.fromEntries(Object.keys(update).map((id) => [id, project(id)])),
      destroyed: (args.destroy as string[] | undefined) ?? [],
    };
  }
  throw new Error(`unexpected ${name}`);
}

let who = "ada";
let now = 1_000_000;
function reads() {
  return createAccountReads({
    fetch: (path, init) => wgwFetch(path, init),
    readJson: (res) => res.json(),
    identity: () => who,
  });
}
function operationsWith(account = reads()) {
  return createWgwProjectOperations(account, {
    fetch: (path, init) => wgwFetch(path, init),
    readJson: (res) => res.json(),
    accountId: () => who,
  });
}

beforeEach(() => {
  who = "ada";
  sent = [];
  calls = [];
  groups = [];
  answer = defaultAnswer;
  window.localStorage.clear();
  resetCrossTabLockForTests();
  wgwFetch.mockImplementation(async (path: string, init?: RequestInit) => serve(path, init));
  vi.spyOn(Date, "now").mockImplementation(() => now);
});

afterEach(() => {
  wgwFetch.mockReset();
  vi.restoreAllMocks();
});

describe("createWgwProjectOperations", () => {
  it("lists active Projects through the shared read and archived ones page by page", async () => {
    const operations = operationsWith();
    expect(await operations.list()).toEqual([project("p1")]);
    await operations.list({ archived: true });
    expect(sent).toEqual(["Project/query+Project/get", "Project/query+Project/get"]);
    const queries = calls.filter(([name]) => name === "Project/query").map(([, args]) => args);
    expect(queries[0]).toMatchObject({ filter: { archived: false }, position: 0, limit: 100 });
    expect(queries[1]).toMatchObject({ filter: { archived: true }, position: 0, limit: 100 });
  });

  it("reads Team slugs, names and role from UserSettings", async () => {
    groups = [
      { id: "principals/groups/design", displayName: "Design", isTeamAdmin: true },
      { id: "principals/groups/sales/", displayName: "Sales" },
    ];
    expect(await operationsWith().listTeams()).toEqual({
      username: "ada",
      teams: [
        { slug: "design", displayName: "Design", isTeamAdmin: true },
        { slug: "sales", displayName: "Sales", isTeamAdmin: false },
      ],
    });
  });

  it("creates, renames, archives, restores and purges with Project/set", async () => {
    const operations = operationsWith();
    expect(await operations.create({ teamSlug: "design", name: "Brand" })).toEqual(project("p2"));
    await operations.patch("p1", { name: "Brand book" });
    await operations.archive("p1");
    await operations.unarchive("p1");
    await operations.purge("p1");
    expect(calls.map(([, args]) => ({ ...args, accountId: undefined }))).toEqual([
      { accountId: undefined, create: { p: { teamSlug: "design", name: "Brand" } } },
      { accountId: undefined, update: { p1: { name: "Brand book" } } },
      { accountId: undefined, update: { p1: { archived: true } } },
      { accountId: undefined, update: { p1: { archived: false } } },
      { accountId: undefined, destroy: ["p1"] },
    ]);
  });

  it("turns a refusal into the WgwRequestError status the REST route had", async () => {
    answer = (name, args) =>
      name === "Project/set"
        ? {
            notUpdated: {
              p1: { type: "forbidden", description: "Only a team admin can change a Project." },
              p2: {
                type: "forbidden",
                description: "Unarchive it first.",
                "wgw:reason": "archived",
              },
            },
            notDestroyed: { p3: { type: "notFound", description: "Project not found." } },
          }
        : defaultAnswer(name, args);
    const operations = operationsWith();
    const failure = (run: Promise<unknown>): Promise<WgwRequestError> =>
      run.then(
        () => {
          throw new Error("expected a refusal");
        },
        (error: unknown) => error as WgwRequestError,
      );

    const forbidden = await failure(operations.archive("p1"));
    expect(forbidden).toBeInstanceOf(WgwRequestError);
    expect(forbidden.status).toBe(403);
    expect(forbidden.message).toContain("Only a team admin");
    expect((await failure(operations.patch("p2", { name: "x" }))).status).toBe(409);
    expect((await failure(operations.purge("p3"))).status).toBe(404);
  });

  it("passes on the HTTP status of a failed request", async () => {
    wgwFetch.mockImplementation(async () => json({ type: "about:blank" }, 401));
    const failure = await operationsWith()
      .create({ teamSlug: "design", name: "Brand" })
      .then(
        () => null,
        (error: unknown) => error as WgwRequestError,
      );
    expect(failure?.status).toBe(401);
  });

  describe("shared list reads", () => {
    it("reads the Projects and UserSettings once for any number of callers", async () => {
      const operations = operationsWith();
      await Promise.all([1, 2, 3, 4, 5].map(() => operations.list()));
      await Promise.all([1, 2, 3].map(() => operations.listTeams()));
      await operations.list();
      expect(sent.sort()).toEqual(["Project/query+Project/get", "UserSettings/get"]);
    });

    it("a Project ring reads the Projects again, never the settings (#3221)", async () => {
      const operations = operationsWith();
      await operations.listTeams();
      await operations.listTeams({ state: "S1" });
      await operations.listTeams({ state: "S2" });
      expect(sent).toEqual(["UserSettings/get"]);
    });

    it("serves the push state the list was read for, and asks only what changed for a newer one", async () => {
      const operations = operationsWith();
      await Promise.all([1, 2, 3].map(() => operations.list({ state: "S1" })));
      await operations.list({ state: "S1" });
      expect(sent).toEqual(["Project/query+Project/get"]);

      answer = (name, args) =>
        name === "Project/changes"
          ? { newState: "S2", created: ["p2"], updated: [], destroyed: ["p1"] }
          : name === "Project/get"
            ? { state: "S2", list: [project("p2")] }
            : defaultAnswer(name, args);
      expect(await operations.list({ state: "S2" })).toEqual([project("p2")]);
      expect(sent).toEqual(["Project/query+Project/get", "Project/changes", "Project/get"]);
      expect(calls.at(-1)?.[1]).toMatchObject({ ids: ["p2"] });
    });

    it("starts from the kept list after it aged: one Project/changes and nothing more when nothing changed", async () => {
      await operationsWith().list();
      now += ACCOUNT_READ_MAX_AGE_MS + 1;

      expect(await operationsWith().list()).toEqual([project("p1")]);
      expect(sent).toEqual(["Project/query+Project/get", "Project/changes"]);
      expect(calls.at(-1)?.[1]).toMatchObject({ sinceState: "S1" });
    });

    it("drops a Project archived elsewhere from the active list", async () => {
      const operations = operationsWith();
      await operations.list();
      answer = (name, args) =>
        name === "Project/changes"
          ? { newState: "S2", created: [], updated: ["p1"], destroyed: [] }
          : name === "Project/get"
            ? { state: "S2", list: [project("p1", true)] }
            : defaultAnswer(name, args);
      expect(await operations.list({ state: "S2" })).toEqual([]);
    });

    it("reads the whole list when the server cannot calculate the changes", async () => {
      const operations = operationsWith();
      await operations.list();
      answer = (name, args) =>
        name === "Project/changes"
          ? ["error", { type: "cannotCalculateChanges" }]
          : defaultAnswer(name, args);
      await operations.list({ state: "S9" });
      expect(sent).toEqual([
        "Project/query+Project/get",
        "Project/changes",
        "Project/query+Project/get",
      ]);
    });

    it("reads the whole list when more Projects changed than one Project/get takes", async () => {
      const operations = operationsWith();
      await operations.list();
      const many = Array.from({ length: 501 }, (_, index) => `x${index}`);
      answer = (name, args) =>
        name === "Project/changes"
          ? { newState: "S2", created: [], updated: many, destroyed: [] }
          : defaultAnswer(name, args);
      expect(await operations.list({ state: "S2" })).toEqual([project("p1")]);
      expect(sent).toEqual([
        "Project/query+Project/get",
        "Project/changes",
        "Project/query+Project/get",
      ]);
    });

    it("a write drops the shared list, so the next read asks the server for all of it", async () => {
      const operations = operationsWith();
      await operations.list();
      await operations.create({ teamSlug: "design", name: "Brand" });
      await operations.list();
      expect(sent).toEqual([
        "Project/query+Project/get",
        "Project/set",
        "Project/query+Project/get",
      ]);
    });

    it("never hands one account's list to the next one signed in", async () => {
      answer = (name, args) =>
        name === "Project/get" ? { state: "S1", list: [{ id: who }] } : defaultAnswer(name, args);
      const account = reads();
      const operations = operationsWith(account);
      expect(await operations.list()).toEqual([{ id: "ada" }]);
      who = "bob";
      expect(await operations.list()).toEqual([{ id: "bob" }]);
      account.invalidateAll();
      expect(await operations.list()).toEqual([{ id: "bob" }]);
      expect(sent).toEqual(Array(3).fill("Project/query+Project/get"));
    });

    it("keeps archived Projects out of the shared list", async () => {
      const operations = operationsWith();
      await operations.list();
      await operations.list({ archived: true });
      await operations.list({ archived: true });
      expect(sent).toEqual(Array(3).fill("Project/query+Project/get"));
    });

    it("answers a failed shared read with a WgwRequestError carrying the status", async () => {
      wgwFetch.mockImplementation(async () => json({ error: "no" }, 401));
      const failure = await operationsWith()
        .list()
        .catch((error: unknown) => error);
      expect((failure as WgwRequestError).status).toBe(401);
    });
  });
});
