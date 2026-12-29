import { describe, expect, it } from "vitest";
import { JmapClient } from "../core/JmapClient.js";
import type { JmapInvocation } from "../core/types.js";
import { TASK_PROPERTIES } from "./JmapTasksAdapter.js";
import { JmapTasksClient } from "./JmapTasksClient.js";
import type { JmapTask, JmapTaskList } from "./types.js";

const SESSION_URL = "https://wgw.test/jmap/session";
const API_URL = "https://wgw.test/jmap";

/**
 * A small Tasks server: lists, tasks, `Task/query` (sort by id, `uid` and
 * `inTaskList` filters), `/get` with result references, `/changes` answered
 * from `changes`, and `Task/set` that honours `wgw:ifMatch`.
 */
class FakeTasksJmap {
  lists: JmapTaskList[] = [{ id: "inbox", name: "Inbox" }];
  tasks = new Map<string, JmapTask>();
  state = "s1";
  queryState = "q1";
  maxObjectsInGet = 500;
  requests: JmapInvocation[][] = [];
  changes: Record<string, { created: string[]; updated: string[]; destroyed: string[] }> = {};
  #next = 0;

  add(count: number, listId = "inbox") {
    for (let i = 0; i < count; i++) {
      const id = `t${String(this.tasks.size).padStart(5, "0")}`;
      this.tasks.set(id, {
        id,
        uid: `uid-${id}`,
        taskListIds: { [listId]: true },
        title: id,
        "wgw:etag": '"e1"',
      });
    }
  }

  fetch = async (input: string, init?: RequestInit): Promise<Response> => {
    if (input === SESSION_URL) {
      return Response.json({
        capabilities: {
          "urn:ietf:params:jmap:core": {
            maxObjectsInGet: this.maxObjectsInGet,
            maxCallsInRequest: 32,
          },
          "urn:ietf:params:jmap:tasks": {},
        },
        accounts: { ada: {} },
        primaryAccounts: { "urn:ietf:params:jmap:tasks": "ada" },
        apiUrl: API_URL,
        state: "session",
      });
    }
    const { methodCalls } = JSON.parse(String(init!.body)) as { methodCalls: JmapInvocation[] };
    this.requests.push(methodCalls);
    const responses: JmapInvocation[] = [];
    for (const [name, raw, callId] of methodCalls) {
      const args = { ...raw };
      for (const key of Object.keys(raw).filter((k) => k.startsWith("#"))) {
        const ref = raw[key] as { resultOf: string; path: string };
        const source = responses.find(([, , id]) => id === ref.resultOf)![1];
        args[key.slice(1)] = source[ref.path.slice(1)];
      }
      responses.push([name, this.#handle(name, args), callId]);
    }
    return Response.json({ sessionState: "session", methodResponses: responses });
  };

  #handle(name: string, args: Record<string, unknown>): Record<string, unknown> {
    const ids = args.ids as string[] | null | undefined;
    switch (name) {
      case "TaskList/get":
        return {
          state: this.state,
          list: ids === null ? this.lists : this.lists.filter((l) => ids?.includes(l.id)),
          notFound: [],
        };
      case "Task/get": {
        if (ids!.length > this.maxObjectsInGet) throw new Error("requestTooLarge");
        return {
          state: this.state,
          list: ids!.flatMap((id) => this.tasks.get(id) ?? []),
          notFound: [],
        };
      }
      case "Task/query": {
        const filter = (args.filter ?? {}) as { uid?: string; inTaskList?: string };
        const all = [...this.tasks.values()]
          .filter((t) => !filter.uid || t.uid === filter.uid)
          .filter((t) => !filter.inTaskList || t.taskListIds[filter.inTaskList])
          .map((t) => t.id)
          .sort();
        const position = (args.position as number) ?? 0;
        const limit = (args.limit as number) ?? all.length;
        return {
          queryState: this.queryState,
          ids: all.slice(position, position + limit),
          total: all.length,
          position,
        };
      }
      case "TaskList/changes":
      case "Task/changes": {
        const type = name.split("/")[0];
        return {
          oldState: args.sinceState,
          newState: `${type}-new`,
          hasMoreChanges: false,
          ...(this.changes[type] ?? { created: [], updated: [], destroyed: [] }),
        };
      }
      case "Task/set": {
        const ifMatch = (args["wgw:ifMatch"] ?? {}) as Record<string, string>;
        const out = {
          newState: "s2",
          created: {} as Record<string, unknown>,
          updated: {} as Record<string, unknown>,
          destroyed: [] as string[],
          notUpdated: {} as Record<string, unknown>,
          notDestroyed: {} as Record<string, unknown>,
        };
        for (const [creationId, task] of Object.entries(
          (args.create ?? {}) as Record<string, JmapTask>,
        )) {
          const id = `srv-${++this.#next}`;
          this.tasks.set(id, { ...task, id, "wgw:etag": '"c1"' });
          out.created[creationId] = { id, uid: task.uid, "wgw:etag": '"c1"' };
        }
        for (const [id, patch] of Object.entries((args.update ?? {}) as Record<string, object>)) {
          const current = this.tasks.get(id)!;
          if (ifMatch[id] && ifMatch[id] !== current["wgw:etag"]) {
            out.notUpdated[id] = { type: "wgw:etagMismatch", "wgw:etag": current["wgw:etag"] };
            continue;
          }
          this.tasks.set(id, { ...current, ...patch, "wgw:etag": '"e2"' });
          out.updated[id] = { "wgw:etag": '"e2"' };
        }
        for (const id of (args.destroy ?? []) as string[]) {
          this.tasks.delete(id);
          out.destroyed.push(id);
        }
        return out;
      }
      default:
        throw new Error(`unexpected ${name}`);
    }
  }
}

async function connect(server: FakeTasksJmap): Promise<JmapTasksClient> {
  const client = new JmapClient({ sessionUrl: SESSION_URL, fetch: server.fetch });
  await client.connect();
  return new JmapTasksClient(client);
}

describe("JmapTasksClient.snapshot", () => {
  it("reads lists and up to maxObjectsInGet tasks in one request", async () => {
    const server = new FakeTasksJmap();
    server.add(300);
    const snapshot = await (await connect(server)).snapshot();
    expect(server.requests).toHaveLength(1);
    expect(server.requests[0]!.map(([name]) => name)).toEqual([
      "TaskList/get",
      "Task/query",
      "Task/get",
    ]);
    expect(snapshot.tasks).toHaveLength(300);
    expect(snapshot.lists.map((l) => l.id)).toEqual(["inbox"]);
    expect(snapshot.state).toBe("s1");
  });

  it("reads the other pages of a large account in one more request", async () => {
    const server = new FakeTasksJmap();
    server.add(1200);
    const snapshot = await (await connect(server)).snapshot();
    expect(server.requests).toHaveLength(2);
    expect(server.requests[1]!.map(([name]) => name)).toEqual([
      "Task/query",
      "Task/get",
      "Task/query",
      "Task/get",
    ]);
    expect(new Set(snapshot.tasks.map((t) => t.id)).size).toBe(1200);
  });

  it("starts again when the result set changed between its requests", async () => {
    const server = new FakeTasksJmap();
    server.add(700);
    const original = server.fetch;
    let posts = 0;
    server.fetch = async (input, init) => {
      if (input === API_URL && ++posts === 2) server.queryState = "q2";
      return original(input, init);
    };
    const snapshot = await (await connect(server)).snapshot();
    expect(posts).toBe(4);
    expect(snapshot.tasks).toHaveLength(700);
  });
});

describe("JmapTasksClient.snapshot with the list on screen first (#3271)", () => {
  function threeLists() {
    const server = new FakeTasksJmap();
    server.lists = [
      { id: "inbox", name: "Inbox" },
      { id: "work", name: "Work" },
      { id: "home", name: "Home" },
    ];
    server.add(300, "inbox");
    server.add(1200, "work");
    server.add(40, "home");
    return server;
  }

  const queries = (request: JmapInvocation[]) =>
    request
      .filter(([name]) => name === "Task/query")
      .map(([, args]) => (args.filter as { inTaskList?: string } | undefined)?.inTaskList ?? "*");

  it("reads the opened list first, in requests of its own, then the others one query each", async () => {
    const server = threeLists();
    const snapshot = await (await connect(server)).snapshot({ firstListId: "work" });
    expect(server.requests[0]!.map(([name]) => name)).toEqual([
      "TaskList/get",
      "Task/query",
      "Task/get",
    ]);
    expect(server.requests.map(queries)).toEqual([["work"], ["work", "work"], ["inbox", "home"]]);
    expect(snapshot.tasks).toHaveLength(1540);
    expect(new Set(snapshot.tasks.map((t) => t.id)).size).toBe(1540);
    expect(snapshot.state).toBe("s1");
  });

  it("reports what it has after each request while more is to come", async () => {
    const server = threeLists();
    const reports: { tasks: number; lists: number }[] = [];
    await (
      await connect(server)
    ).snapshot({
      firstListId: "work",
      onProgress: (partial) =>
        reports.push({ tasks: partial.tasks.length, lists: partial.lists.length }),
    });
    // A short first page of Work, then all of Work; the last request's result is the snapshot itself.
    expect(reports).toEqual([
      { tasks: 200, lists: 3 },
      { tasks: 1200, lists: 3 },
    ]);
  });

  it("reports nothing for an account that fits in one request", async () => {
    const server = new FakeTasksJmap();
    server.add(30);
    let reports = 0;
    await (await connect(server)).snapshot({ onProgress: () => reports++ });
    expect(reports).toBe(0);
    expect(server.requests).toHaveLength(1);
  });

  it("keeps full pages when nothing is painted", async () => {
    const server = threeLists();
    await (await connect(server)).snapshot({ firstListId: "work" });
    const firstQuery = server.requests[0]!.find(([name]) => name === "Task/query")!;
    expect(firstQuery[1].limit).toBe(500);
  });

  it("asks for a short first page when it paints progress", async () => {
    const server = threeLists();
    await (await connect(server)).snapshot({ firstListId: "work", onProgress: () => undefined });
    const firstQuery = server.requests[0]!.find(([name]) => name === "Task/query")!;
    expect(firstQuery[1].limit).toBe(200);
    expect(server.requests.map(queries)).toEqual([["work"], ["work", "work"], ["inbox", "home"]]);
  });

  it("reads every list when the opened one is gone", async () => {
    const server = threeLists();
    const snapshot = await (await connect(server)).snapshot({ firstListId: "deleted" });
    expect(snapshot.tasks).toHaveLength(1540);
    expect(server.requests.map(queries)).toEqual([
      ["deleted"],
      ["inbox", "work", "home"],
      ["work", "work"],
    ]);
  });

  it("starts again when the result set changed while the other lists were read", async () => {
    const server = threeLists();
    const original = server.fetch;
    let posts = 0;
    server.fetch = async (input, init) => {
      if (input === API_URL && ++posts === 3) server.queryState = "q2";
      return original(input, init);
    };
    const snapshot = await (await connect(server)).snapshot({ firstListId: "work" });
    expect(snapshot.tasks).toHaveLength(1540);
    expect(posts).toBe(6);
  });

  it("keeps reading when the result set changes after the list is painted", async () => {
    const server = threeLists();
    const original = server.fetch;
    let posts = 0;
    server.fetch = async (input, init) => {
      if (input === API_URL && ++posts >= 2 && posts <= 4) server.queryState = `q${posts}`;
      return original(input, init);
    };
    const snapshot = await (
      await connect(server)
    ).snapshot({ firstListId: "work", onProgress: () => undefined });
    expect(new Set(snapshot.tasks.map((t) => t.id)).size).toBe(1540);
    expect(snapshot.state).toBe("s1");
  });
});

describe("JmapTasksClient.changes", () => {
  it("pulls list and task changes with the changed records in one request", async () => {
    const server = new FakeTasksJmap();
    server.add(3);
    server.changes = {
      TaskList: { created: [], updated: ["inbox"], destroyed: [] },
      Task: { created: ["t00002"], updated: ["t00000"], destroyed: ["gone"] },
    };
    const round = await (await connect(server)).changes("s1");
    expect(server.requests).toHaveLength(1);
    expect(server.requests[0]!.map(([name]) => name)).toEqual([
      "TaskList/changes",
      "TaskList/get",
      "TaskList/get",
      "Task/changes",
      "Task/get",
      "Task/get",
    ]);
    expect(round.tasks.records.map((t) => t.id).sort()).toEqual(["t00000", "t00002"]);
    expect(round.tasks.destroyed).toEqual(["gone"]);
    expect(round.lists.records.map((l) => l.id)).toEqual(["inbox"]);
    // The list state was read first: a write between the two calls comes again.
    expect(round.newState).toBe("TaskList-new");
  });
});

describe("JmapTasksClient.setTasks", () => {
  it("writes, guards each task with wgw:ifMatch and reads every written task in one request", async () => {
    const server = new FakeTasksJmap();
    server.add(3);
    const result = await (
      await connect(server)
    ).setTasks({
      create: { c0: { uid: "uid-new", taskListIds: { inbox: true }, title: "New" } },
      update: { t00000: { title: "Renamed" }, t00001: { title: "Stale" } },
      destroy: ["t00002"],
      ifMatch: { t00000: '"e1"', t00001: '"old"' },
    });
    expect(server.requests).toHaveLength(1);
    const [set] = server.requests[0]!;
    expect(set[1]["wgw:ifMatch"]).toEqual({ t00000: '"e1"', t00001: '"old"' });
    expect(result.set.notUpdated?.t00001?.type).toBe("wgw:etagMismatch");
    expect(result.tasks.get("t00000")?.title).toBe("Renamed");
    expect(result.tasks.has("t00001")).toBe(false);
    const createdId = result.set.created?.c0?.id as string;
    expect(result.tasks.get(createdId)?.title).toBe("New");
  });

  it("reads a create without a uid in one more request", async () => {
    const server = new FakeTasksJmap();
    const result = await (
      await connect(server)
    ).setTasks({
      create: { c0: { taskListIds: { inbox: true }, title: "No uid" } },
    });
    expect(server.requests).toHaveLength(2);
    expect(result.tasks.get(result.set.created!.c0!.id as string)?.title).toBe("No uid");
  });
});

describe("JmapTasksClient Task/get properties", () => {
  it("asks for TASK_PROPERTIES on every Task/get: snapshot, changes and write read-back", async () => {
    const server = new FakeTasksJmap();
    server.add(3);
    server.changes = {
      TaskList: { created: [], updated: [], destroyed: [] },
      Task: { created: ["t00002"], updated: ["t00000"], destroyed: [] },
    };
    const tasks = await connect(server);
    await tasks.snapshot();
    await tasks.changes("s1");
    await tasks.setTasks({
      create: { c0: { uid: "uid-new", taskListIds: { inbox: true }, title: "New" } },
      update: { t00001: { title: "Renamed" } },
    });
    await tasks.setTasks({ create: { c1: { taskListIds: { inbox: true }, title: "No uid" } } });
    const gets = server.requests.flat().filter(([name]) => name === "Task/get");
    expect(gets.length).toBeGreaterThanOrEqual(6);
    for (const [, args] of gets) expect(args.properties).toEqual([...TASK_PROPERTIES]);
    // TaskList/get is not narrowed.
    const listGets = server.requests.flat().filter(([name]) => name === "TaskList/get");
    for (const [, args] of listGets) expect(args).not.toHaveProperty("properties");
  });
});
