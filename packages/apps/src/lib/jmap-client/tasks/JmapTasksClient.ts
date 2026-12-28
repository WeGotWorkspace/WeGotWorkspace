import { pullChangesRound, type RoundTypeResult } from "../adapter/changes-round.js";
import { JmapMethodError, JmapRequestError } from "../core/errors.js";
import { maxObjectsInGet } from "../core/get-chunks.js";
import type { JmapClient } from "../core/JmapClient.js";
import {
  CORE_CAPABILITY,
  TASKS_CAPABILITY,
  type GetResponse,
  type JmapId,
  type JmapInvocation,
  type JmapMethodErrorArgs,
  type JmapResponse,
  type JmapState,
  type QueryResponse,
  type SetResponse,
} from "../core/types.js";
import { TASK_PROPERTIES } from "./JmapTasksAdapter.js";
import type { JmapTask, JmapTaskList, JmapTaskSetEntry } from "./types.js";

export const TASKS_USING = [CORE_CAPABILITY, TASKS_CAPABILITY];

const TASK_LIST = "TaskList";
const TASK = "Task";

type PageCalls = { query: string; get: string; calls: JmapInvocation[] };

/** A snapshot whose `queryState` moved between its requests is taken again this often. */
const MAX_SNAPSHOT_ATTEMPTS = 3;

/** Every list and task the account can see, and the state they reflect. */
export type JmapTasksSnapshot = {
  state: JmapState;
  lists: JmapTaskList[];
  tasks: JmapTask[];
};

/** One inbound round for both types, and the state to resume from next time. */
export type JmapTasksChanges = {
  newState: JmapState;
  lists: RoundTypeResult<JmapTaskList>;
  tasks: RoundTypeResult<JmapTask>;
};

export type JmapTaskSetArgs = {
  create?: Record<string, Partial<JmapTask>>;
  update?: Record<JmapId, Record<string, unknown>>;
  destroy?: JmapId[];
  /** Vendor per-task concurrency (spec decision 3): `{taskId: etag}`. */
  ifMatch?: Record<JmapId, string>;
};

export type JmapTaskSetResult = {
  set: SetResponse<JmapTaskSetEntry>;
  /** The written tasks as they are now: every created and updated id the server answered. */
  tasks: Map<JmapId, JmapTask>;
};

export type JmapTaskListSetArgs = {
  create?: Record<string, Partial<JmapTaskList>>;
  update?: Record<JmapId, Record<string, unknown>>;
  destroy?: JmapId[];
  onDestroyRemoveTasks?: boolean;
};

export type JmapTaskListSetResult = {
  set: SetResponse<JmapTaskList>;
  /** Created lists as answered, and updated lists as read after the write. */
  lists: Map<JmapId, JmapTaskList>;
};

function invocation(response: JmapResponse, name: string, callId: string): Record<string, unknown> {
  const found = response.methodResponses.find(([, , id]) => id === callId);
  if (!found) throw new JmapRequestError(`No response for method call ${name} (${callId})`);
  if (found[0] === "error") {
    throw new JmapMethodError(name, callId, found[1] as JmapMethodErrorArgs);
  }
  return found[1];
}

/**
 * Task and TaskList methods of draft-ietf-jmap-tasks-07 (#3170 chunk D), over
 * one {@link JmapClient}. Each method is one HTTP request where the protocol
 * allows it: a write carries the read of what it wrote, a pull carries the
 * reads of what changed.
 */
export class JmapTasksClient {
  readonly client: JmapClient;

  constructor(client: JmapClient) {
    this.client = client;
  }

  accountId(): JmapId {
    return this.client.primaryAccountId(TASKS_CAPABILITY);
  }

  #maxPerGet(): number {
    return maxObjectsInGet(this.client.session);
  }

  #maxCalls(): number {
    const core = this.client.session.capabilities[CORE_CAPABILITY] as
      { maxCallsInRequest?: unknown } | undefined;
    const value = Number(core?.maxCallsInRequest);
    return Number.isFinite(value) && value >= 4 ? Math.floor(value) : 16;
  }

  /** The account state, from an empty `TaskList/get`: what a pull would resume from now. */
  async state(): Promise<JmapState> {
    const response = await this.client.call<GetResponse<JmapTaskList>>(
      `${TASK_LIST}/get`,
      { accountId: this.accountId(), ids: [] },
      TASKS_USING,
    );
    return response.state;
  }

  async getTaskLists(ids: JmapId[] | null): Promise<GetResponse<JmapTaskList>> {
    return this.client.call<GetResponse<JmapTaskList>>(
      `${TASK_LIST}/get`,
      { accountId: this.accountId(), ids },
      TASKS_USING,
    );
  }

  async getTasks(ids: JmapId[]): Promise<GetResponse<JmapTask>> {
    return this.client.call<GetResponse<JmapTask>>(
      `${TASK}/get`,
      { accountId: this.accountId(), ids, properties: [...TASK_PROPERTIES] },
      TASKS_USING,
    );
  }

  /**
   * Every list and task: `TaskList/get` and the first `Task/query` page with a
   * back-referenced `Task/get`, in one request. An account with more tasks
   * than one `/get` may return sends the other pages in one more request. The
   * state is the one `TaskList/get` read first, so a change made while the
   * pages are read shows up again in the next pull.
   */
  async snapshot(): Promise<JmapTasksSnapshot> {
    for (let attempt = 1; attempt <= MAX_SNAPSHOT_ATTEMPTS; attempt++) {
      const snapshot = await this.#snapshotOnce();
      if (snapshot) return snapshot;
    }
    throw new JmapRequestError("Task/query kept changing while the tasks were read");
  }

  async #snapshotOnce(): Promise<JmapTasksSnapshot | null> {
    const accountId = this.accountId();
    const pageSize = this.#maxPerGet();
    const listsCall = this.client.nextCallId();
    const first = this.#pageCalls(accountId, 0, pageSize);
    const response = await this.client.request(
      [[`${TASK_LIST}/get`, { accountId, ids: null }, listsCall], ...first.calls],
      TASKS_USING,
    );
    const lists = invocation(
      response,
      `${TASK_LIST}/get`,
      listsCall,
    ) as unknown as GetResponse<JmapTaskList>;
    const firstPage = this.#readPage(response, first);
    const tasks = [...firstPage.tasks];
    const total = firstPage.query.total ?? tasks.length;

    // Pages that fit in one request each: a query and its get per page.
    const pagesPerRequest = Math.max(1, Math.floor(this.#maxCalls() / 2));
    let position = firstPage.query.ids.length;
    while (position < total && firstPage.query.ids.length > 0) {
      const pages: PageCalls[] = [];
      for (let p = 0; p < pagesPerRequest && position + p * pageSize < total; p++) {
        pages.push(this.#pageCalls(accountId, position + p * pageSize, pageSize));
      }
      const more = await this.client.request(
        pages.flatMap((page) => page.calls),
        TASKS_USING,
      );
      for (const page of pages) {
        const read = this.#readPage(more, page);
        if (read.query.queryState !== firstPage.query.queryState) return null;
        tasks.push(...read.tasks);
        position += read.query.ids.length;
        if (read.query.ids.length === 0) return null;
      }
    }
    return { state: lists.state, lists: lists.list, tasks };
  }

  #pageCalls(accountId: JmapId, position: number, limit: number): PageCalls {
    const query = this.client.nextCallId();
    const get = this.client.nextCallId();
    const calls: JmapInvocation[] = [
      [
        `${TASK}/query`,
        { accountId, sort: [{ property: "id" }], position, limit, calculateTotal: true },
        query,
      ],
      [
        `${TASK}/get`,
        {
          accountId,
          "#ids": { resultOf: query, name: `${TASK}/query`, path: "/ids" },
          properties: [...TASK_PROPERTIES],
        },
        get,
      ],
    ];
    return { query, get, calls };
  }

  #readPage(
    response: JmapResponse,
    page: { query: string; get: string },
  ): { query: QueryResponse; tasks: JmapTask[] } {
    const query = invocation(response, `${TASK}/query`, page.query) as unknown as QueryResponse;
    const got = invocation(response, `${TASK}/get`, page.get) as unknown as GetResponse<JmapTask>;
    return { query, tasks: got.list };
  }

  /**
   * One inbound round in one request (spec decision 9): `TaskList/changes` and
   * `Task/changes` since `sinceState`, each with referenced gets of what was
   * created and updated. Only changed tasks travel. TaskList and Task share
   * the account state; the round resumes from the TaskList state, which was
   * read first, so a write landing between the two calls comes again.
   * Throws {@link JmapMethodError} `cannotCalculateChanges` for a stale state.
   */
  async changes(sinceState: JmapState): Promise<JmapTasksChanges> {
    const accountId = this.accountId();
    this.client.setState(accountId, TASK_LIST, sinceState);
    this.client.setState(accountId, TASK, sinceState);
    const round = await pullChangesRound({
      client: this.client,
      accountId,
      using: TASKS_USING,
      types: [TASK_LIST, TASK],
      properties: { [TASK]: TASK_PROPERTIES },
    });
    const empty = { records: [], destroyed: [] };
    return {
      newState: this.client.getState(accountId, TASK_LIST) ?? sinceState,
      lists: (round.get(TASK_LIST) ?? empty) as RoundTypeResult<JmapTaskList>,
      tasks: (round.get(TASK) ?? empty) as RoundTypeResult<JmapTask>,
    };
  }

  /**
   * `Task/set` and a read of every task it wrote, in one request where it can.
   * An update is read back by id. A create's id is the server's, so it is
   * found by its `uid` in its list (`Task/query` + referenced `Task/get`)
   * while the request has room for those calls; the rest are read in one more
   * request. Set errors are left in `set` for the caller.
   */
  async setTasks(args: JmapTaskSetArgs): Promise<JmapTaskSetResult> {
    const accountId = this.accountId();
    const setCall = this.client.nextCallId();
    const setArgs: Record<string, unknown> = { accountId };
    if (args.create && Object.keys(args.create).length) setArgs.create = args.create;
    if (args.update && Object.keys(args.update).length) setArgs.update = args.update;
    if (args.destroy?.length) setArgs.destroy = args.destroy;
    if (args.ifMatch && Object.keys(args.ifMatch).length) setArgs["wgw:ifMatch"] = args.ifMatch;
    const calls: JmapInvocation[] = [[`${TASK}/set`, setArgs, setCall]];

    const updateIds = Object.keys(args.update ?? {});
    const readUpdates = updateIds.length ? this.client.nextCallId() : null;
    if (readUpdates) {
      calls.push([
        `${TASK}/get`,
        { accountId, ids: updateIds, properties: [...TASK_PROPERTIES] },
        readUpdates,
      ]);
    }

    const creates = new Map<string, string>(); // creation id -> get call id
    for (const [creationId, task] of Object.entries(args.create ?? {})) {
      const uid = typeof task.uid === "string" && task.uid ? task.uid : null;
      const listId = Object.keys(task.taskListIds ?? {})[0];
      if (!uid || !listId || calls.length + 2 > this.#maxCalls()) continue;
      const query = this.client.nextCallId();
      const get = this.client.nextCallId();
      calls.push(
        [`${TASK}/query`, { accountId, filter: { uid, inTaskList: listId } }, query],
        [
          `${TASK}/get`,
          {
            accountId,
            "#ids": { resultOf: query, name: `${TASK}/query`, path: "/ids" },
            properties: [...TASK_PROPERTIES],
          },
          get,
        ],
      );
      creates.set(creationId, get);
    }

    const response = await this.client.request(calls, TASKS_USING);
    const set = invocation(
      response,
      `${TASK}/set`,
      setCall,
    ) as unknown as SetResponse<JmapTaskSetEntry>;
    const tasks = new Map<JmapId, JmapTask>();
    const keep = (list: JmapTask[]) => {
      for (const task of list) tasks.set(task.id, task);
    };
    if (readUpdates) {
      const got = invocation(
        response,
        `${TASK}/get`,
        readUpdates,
      ) as unknown as GetResponse<JmapTask>;
      keep(got.list.filter((task) => set.updated && task.id in set.updated));
    }
    const unread: JmapId[] = [];
    for (const [creationId, entry] of Object.entries(set.created ?? {})) {
      const id = entry?.id;
      if (!id) continue;
      const getCall = creates.get(creationId);
      if (getCall) {
        const got = invocation(
          response,
          `${TASK}/get`,
          getCall,
        ) as unknown as GetResponse<JmapTask>;
        const found = got.list.find((task) => task.id === id);
        if (found) {
          tasks.set(id, found);
          continue;
        }
      }
      unread.push(id);
    }
    if (unread.length) keep((await this.getTasks(unread)).list);
    return { set, tasks };
  }

  /**
   * `TaskList/set`, with a read of the updated lists in the same request
   * (a create answers with the whole list already).
   */
  async setTaskLists(args: JmapTaskListSetArgs): Promise<JmapTaskListSetResult> {
    const accountId = this.accountId();
    const setCall = this.client.nextCallId();
    const setArgs: Record<string, unknown> = { accountId };
    if (args.create && Object.keys(args.create).length) setArgs.create = args.create;
    if (args.update && Object.keys(args.update).length) setArgs.update = args.update;
    if (args.destroy?.length) setArgs.destroy = args.destroy;
    if (args.onDestroyRemoveTasks) setArgs.onDestroyRemoveTasks = true;
    const calls: JmapInvocation[] = [[`${TASK_LIST}/set`, setArgs, setCall]];
    const updateIds = Object.keys(args.update ?? {});
    const readUpdates = updateIds.length ? this.client.nextCallId() : null;
    if (readUpdates) calls.push([`${TASK_LIST}/get`, { accountId, ids: updateIds }, readUpdates]);

    const response = await this.client.request(calls, TASKS_USING);
    const set = invocation(
      response,
      `${TASK_LIST}/set`,
      setCall,
    ) as unknown as SetResponse<JmapTaskList>;
    const lists = new Map<JmapId, JmapTaskList>();
    for (const entry of Object.values(set.created ?? {})) {
      if (entry?.id) lists.set(entry.id, entry as JmapTaskList);
    }
    if (readUpdates) {
      const got = invocation(
        response,
        `${TASK_LIST}/get`,
        readUpdates,
      ) as unknown as GetResponse<JmapTaskList>;
      for (const list of got.list) {
        if (set.updated && list.id in set.updated) lists.set(list.id, list);
      }
    }
    return { set, lists };
  }
}
