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

/** One `Task/query` result set read in pages: every task, or one list's (`inTaskList`). */
type QueryStream = { taskListId: JmapId | null; position: number; total: number | null };

/** A snapshot whose `queryState` moved between its requests is taken again this often. */
const MAX_SNAPSHOT_ATTEMPTS = 3;
/**
 * The first page when the caller paints progress: the server reads each task
 * of a `Task/get` one by one, so a short first page shows the first rows
 * sooner (#3271). Later pages are full.
 */
const FIRST_PAINT_PAGE = 200;

/** Every list and task the account can see, and the state they reflect. */
export type JmapTasksSnapshot = {
  state: JmapState;
  lists: JmapTaskList[];
  tasks: JmapTask[];
};

export type JmapTasksSnapshotOptions = {
  /**
   * The list on screen: its tasks are read first, in requests of their own, and the
   * other lists after it, one `inTaskList` query each. Without it every task is read
   * in one result set.
   */
  firstListId?: JmapId;
  /** What has been read so far, after each request while more is to come. */
  onProgress?: (partial: JmapTasksSnapshot) => void;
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
   * than one `/get` may return sends the other pages in more requests, as many
   * pages per request as `maxCallsInRequest` allows. With `firstListId` the
   * first query is that list's, its other pages go in requests of their own,
   * and every other list follows with a query of its own. Each page must answer
   * the `queryState` of the first page, or the snapshot starts again. The state
   * is the one `TaskList/get` read first, so a change made while the pages are
   * read shows up again in the next pull.
   */
  async snapshot(options: JmapTasksSnapshotOptions = {}): Promise<JmapTasksSnapshot> {
    for (let attempt = 1; attempt <= MAX_SNAPSHOT_ATTEMPTS; attempt++) {
      const snapshot = await this.#snapshotOnce(options);
      if (snapshot) return snapshot;
    }
    throw new JmapRequestError("Task/query kept changing while the tasks were read");
  }

  async #snapshotOnce({
    firstListId,
    onProgress,
  }: JmapTasksSnapshotOptions): Promise<JmapTasksSnapshot | null> {
    const accountId = this.accountId();
    const pageSize = this.#maxPerGet();
    const pagesPerRequest = Math.max(1, Math.floor(this.#maxCalls() / 2));
    const head: QueryStream = { taskListId: firstListId ?? null, position: 0, total: null };
    const listsCall = this.client.nextCallId();
    const firstSize = onProgress ? Math.min(pageSize, FIRST_PAINT_PAGE) : pageSize;
    const first = this.#pageCalls(accountId, 0, firstSize, head.taskListId);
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
    let queryState = firstPage.query.queryState;
    let painted = false;
    let rereads = 0;
    // By id: a task in two lists comes once.
    const tasks = new Map<JmapId, JmapTask>();
    const take = (page: JmapTask[]) => {
      for (const task of page) tasks.set(task.id, task);
    };
    take(firstPage.tasks);
    head.position = firstPage.query.ids.length;
    head.total = firstPage.query.total ?? head.position;
    if (head.position === 0 && head.total > 0) return null;

    // After the list on screen: every other list, each its own result set.
    const others: QueryStream[] =
      head.taskListId === null
        ? []
        : lists.list
            .filter((list) => list.id !== head.taskListId)
            .map((list) => ({ taskListId: list.id, position: 0, total: null }));
    const unread = (stream: QueryStream) => stream.total === null || stream.position < stream.total;
    const snapshot = (): JmapTasksSnapshot => ({
      state: lists.state,
      lists: lists.list,
      tasks: [...tasks.values()],
    });

    for (const group of [[head], others]) {
      while (group.some(unread)) {
        if (onProgress) {
          painted = true;
          onProgress(snapshot());
        }
        const pages = this.#nextPages(accountId, group, pagesPerRequest, pageSize);
        const more = await this.client.request(
          pages.flatMap(({ calls }) => calls.calls),
          TASKS_USING,
        );
        const reads = pages.map(({ calls }) => this.#readPage(more, calls));
        const moved = reads.find((read) => read.query.queryState !== queryState);
        if (moved) {
          // Nothing on screen yet: start again. After a paint, a write elsewhere (this
          // tab, another device, a collaborator) must not end the load: the streams of
          // this request are read again from the start at the new state, and the pull
          // from `lists.state` that follows brings in what changed.
          if (!painted) return null;
          // A busy account stops being chased after a few rereads: what moved later is
          // in the pull too.
          if (rereads < MAX_SNAPSHOT_ATTEMPTS * 4) {
            rereads++;
            queryState = moved.query.queryState;
            for (const { stream } of pages) {
              stream.position = 0;
              stream.total = null;
            }
            for (const read of reads) take(read.tasks);
            continue;
          }
        }
        for (const [index, { stream, position }] of pages.entries()) {
          const read = reads[index]!;
          stream.total = read.query.total ?? position + read.query.ids.length;
          // Fewer tasks than the total said: the result set moved.
          if (read.query.ids.length === 0 && position < stream.total) return null;
          take(read.tasks);
          stream.position = position + read.query.ids.length;
        }
      }
    }
    return snapshot();
  }

  /**
   * The pages of the next request: in stream order, at most `max`. A stream whose
   * total is not known yet gets one page (its first).
   */
  #nextPages(
    accountId: JmapId,
    streams: QueryStream[],
    max: number,
    pageSize: number,
  ): { stream: QueryStream; position: number; calls: PageCalls }[] {
    const pages: { stream: QueryStream; position: number; calls: PageCalls }[] = [];
    for (const stream of streams) {
      let position = stream.position;
      while (pages.length < max && (stream.total === null || position < stream.total)) {
        pages.push({
          stream,
          position,
          calls: this.#pageCalls(accountId, position, pageSize, stream.taskListId),
        });
        if (stream.total === null) break;
        position += pageSize;
      }
    }
    return pages;
  }

  #pageCalls(
    accountId: JmapId,
    position: number,
    limit: number,
    taskListId: JmapId | null = null,
  ): PageCalls {
    const query = this.client.nextCallId();
    const get = this.client.nextCallId();
    const calls: JmapInvocation[] = [
      [
        `${TASK}/query`,
        {
          accountId,
          ...(taskListId === null ? {} : { filter: { inTaskList: taskListId } }),
          sort: [{ property: "id" }],
          position,
          limit,
          calculateTotal: true,
        },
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
