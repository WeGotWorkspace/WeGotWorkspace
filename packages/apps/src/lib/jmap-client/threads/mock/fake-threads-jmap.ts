import type { JmapInvocation, JmapSetError } from "../../core/types.js";
import type { JmapThreadEntry } from "../types.js";

/**
 * A `ThreadEntry` server in memory for unit tests (#3224): session, query (anchor, limit,
 * rootId), get (`#ids` back-references), set, queryChanges. It keeps only what the web clients
 * rely on; the PHP feature tests hold the real server to the contract.
 */
export type FakeThreadsJmap = {
  fetch: (path: string, init?: RequestInit) => Promise<Response>;
  /** Every method call sent, in order. */
  calls: JmapInvocation[];
  /** HTTP requests to the API endpoint (session fetches left out). */
  requests: JmapInvocation[][];
  seed: (entries: JmapThreadEntry[]) => void;
  entries: () => JmapThreadEntry[];
  /** The next set of this id is refused with this SetError. */
  refuse: (id: string, error: JmapSetError) => void;
  /** The next call of this method answers this method error. */
  failMethod: (method: string, type: string) => void;
  /** The next suggestion create with this change id lands on this existing root. */
  suggestionRoot: (changeId: string, rootId: string) => void;
};

export const FAKE_THREADS_ACCOUNT = "bob";

export function fakeEntry(
  overrides: Partial<JmapThreadEntry> & Pick<JmapThreadEntry, "id">,
): JmapThreadEntry {
  return {
    subjectType: "task",
    subjectId: "t1",
    kind: "comment",
    parentId: null,
    author: { username: "bob", displayName: "Bob" },
    body: "Hello",
    mentions: [],
    reactions: [],
    createdAt: "2026-12-28T10:00:00Z",
    editedAt: null,
    deletedAt: null,
    activity: null,
    resolved: null,
    archived: null,
    changeId: null,
    anchorText: null,
    anchorFrom: null,
    anchorTo: null,
    anchorOccurrence: null,
    ...overrides,
  };
}

type Args = Record<string, unknown>;
type Filter = { subjectType: string; subjectId: string; rootId?: string };

const json = (body: unknown) =>
  new Response(JSON.stringify(body), { headers: { "Content-Type": "application/json" } });

export function createFakeThreadsJmap(): FakeThreadsJmap {
  const store: JmapThreadEntry[] = [];
  let state = 1;
  const changedAt = new Map<string, number>();
  const refusals = new Map<string, JmapSetError>();
  const methodErrors = new Map<string, string>();
  const suggestionRoots = new Map<string, string>();
  const calls: JmapInvocation[] = [];
  const requests: JmapInvocation[][] = [];

  const touch = (id: string) => changedAt.set(id, ++state);
  const subjectIds = (filter: Filter) => {
    const ids = store
      .filter((e) => e.subjectType === filter.subjectType && e.subjectId === filter.subjectId)
      .filter((e) => !filter.rootId || e.id === filter.rootId || e.parentId === filter.rootId)
      .map((e) => e.id);
    // Thread order: each root, then its replies.
    const roots = ids.filter((id) => !store.find((e) => e.id === id)?.parentId);
    return roots.flatMap((root) => [
      root,
      ...ids.filter((id) => store.find((e) => e.id === id)?.parentId === root),
    ]);
  };

  function query(args: Args): Args {
    const filter = args.filter as Filter;
    const ids = subjectIds(filter);
    let position = 0;
    if (typeof args.anchor === "string") {
      position = ids.indexOf(args.anchor) + Number(args.anchorOffset ?? 0);
    }
    // Like the server: a page holds at most maxObjectsInGet ids, with or without `limit`.
    const limit = Math.min(typeof args.limit === "number" ? args.limit : ids.length, 500);
    return {
      accountId: FAKE_THREADS_ACCOUNT,
      queryState: String(state),
      canCalculateChanges: !filter.rootId,
      position,
      ids: ids.slice(position, position + limit),
      total: ids.length,
      canPost: true,
    };
  }

  function set(args: Args): Args {
    const out: Args = { accountId: FAKE_THREADS_ACCOUNT, oldState: String(state) };
    const created: Args = {};
    const notCreated: Args = {};
    for (const [cid, raw] of Object.entries((args.create ?? {}) as Record<string, Args>)) {
      const refused = refusals.get(cid);
      if (refused) {
        refusals.delete(cid);
        notCreated[cid] = refused;
        continue;
      }
      const landsOn = raw.changeId ? suggestionRoots.get(String(raw.changeId)) : undefined;
      const existing = store.find((e) => e.id === (landsOn ?? cid));
      if (existing) {
        created[cid] = existing;
        continue;
      }
      const entry = fakeEntry({
        id: cid,
        subjectType: String(raw.subjectType),
        subjectId: String(raw.subjectId),
        kind: raw.parentId ? "reply" : ((raw.kind as JmapThreadEntry["kind"]) ?? "comment"),
        parentId: (raw.parentId as string) ?? null,
        body: String(raw.body),
        changeId: (raw.changeId as string) ?? null,
        anchorText: (raw.anchorText as string) ?? null,
      });
      store.push(entry);
      touch(entry.id);
      created[cid] = entry;
    }
    const updated: Args = {};
    const notUpdated: Args = {};
    for (const [id, patch] of Object.entries((args.update ?? {}) as Record<string, Args>)) {
      const refused = refusals.get(id);
      const entry = store.find((e) => e.id === id);
      if (refused || !entry) {
        refusals.delete(id);
        notUpdated[id] = refused ?? { type: "notFound" };
        continue;
      }
      const { toggleReaction, ...rest } = patch;
      Object.assign(entry, rest);
      if (typeof toggleReaction === "string") {
        entry.reactions = [...entry.reactions, { emoji: toggleReaction, authors: ["bob"] }];
      }
      touch(id);
      updated[id] = entry;
    }
    const destroyed: string[] = [];
    const notDestroyed: Args = {};
    for (const id of (args.destroy ?? []) as string[]) {
      const refused = refusals.get(id);
      const entry = store.find((e) => e.id === id);
      if (refused || !entry) {
        refusals.delete(id);
        notDestroyed[id] = refused ?? { type: "notFound" };
        continue;
      }
      Object.assign(entry, { body: null, deletedAt: "2026-12-28T11:00:00Z" });
      touch(id);
      destroyed.push(id);
    }
    return {
      ...out,
      newState: String(state),
      created,
      notCreated,
      updated,
      notUpdated,
      destroyed,
      notDestroyed,
    };
  }

  function queryChanges(args: Args): Args {
    const since = Number(args.sinceQueryState);
    const ids = subjectIds(args.filter as Filter);
    const changed = [...changedAt].filter(([, at]) => at > since).map(([id]) => id);
    return {
      accountId: FAKE_THREADS_ACCOUNT,
      oldQueryState: String(args.sinceQueryState),
      newQueryState: String(state),
      removed: changed,
      added: changed.filter((id) => ids.includes(id)).map((id) => ({ id, index: ids.indexOf(id) })),
    };
  }

  function run(name: string, args: Args, responses: JmapInvocation[]): JmapInvocation[1] {
    const ref = args["#ids"] as { resultOf: string } | undefined;
    if (ref) {
      const from = responses.find(([, , id]) => id === ref.resultOf);
      if (!from || from[0] === "error") return { type: "invalidResultReference" };
      args = { ...args, ids: from[1].ids };
    }
    switch (name) {
      case "ThreadEntry/query":
        return query(args);
      case "ThreadEntry/get": {
        const ids = args.ids as string[];
        return {
          accountId: FAKE_THREADS_ACCOUNT,
          state: String(state),
          list: store.filter((e) => ids.includes(e.id)),
          notFound: ids.filter((id) => !store.some((e) => e.id === id)),
        };
      }
      case "ThreadEntry/set":
        return set(args);
      case "ThreadEntry/queryChanges":
        return queryChanges(args);
      default:
        return { type: "unknownMethod" };
    }
  }

  async function fetchImpl(path: string, init?: RequestInit): Promise<Response> {
    if (path.includes("jmap/session")) {
      return json({
        capabilities: {
          "urn:ietf:params:jmap:core": { maxObjectsInGet: 500 },
          "urn:ietf:params:jmap:filenode": {},
          "urn:wgw:jmap:threads": {},
        },
        accounts: { [FAKE_THREADS_ACCOUNT]: {} },
        primaryAccounts: { "urn:wgw:jmap:threads": FAKE_THREADS_ACCOUNT },
        apiUrl: "/api/v1/jmap",
        state: "s",
      });
    }
    const body = JSON.parse(String(init?.body)) as { methodCalls: JmapInvocation[] };
    requests.push(body.methodCalls);
    const responses: JmapInvocation[] = [];
    for (const [name, args, id] of body.methodCalls) {
      calls.push([name, args, id]);
      const failure = methodErrors.get(name);
      if (failure) {
        methodErrors.delete(name);
        responses.push(["error", { type: failure }, id]);
        continue;
      }
      const result = run(name, args, responses);
      responses.push([typeof result.type === "string" ? "error" : name, result, id]);
    }
    return json({ sessionState: "s", methodResponses: responses });
  }

  return {
    fetch: fetchImpl,
    calls,
    requests,
    seed(entries) {
      for (const entry of entries) {
        store.push(structuredClone(entry));
        touch(entry.id);
      }
    },
    entries: () => store,
    refuse: (id, error) => refusals.set(id, error),
    failMethod: (method, type) => methodErrors.set(method, type),
    suggestionRoot: (changeId, rootId) => suggestionRoots.set(changeId, rootId),
  };
}
