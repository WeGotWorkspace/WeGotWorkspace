import { JmapMethodError, JmapRequestError } from "../core/errors.js";
import type { JmapClient } from "../core/JmapClient.js";
import {
  CORE_CAPABILITY,
  THREADS_CAPABILITY,
  type GetResponse,
  type JmapId,
  type JmapInvocation,
  type JmapMethodErrorArgs,
  type JmapResponse,
  type JmapState,
  type QueryChangesResponse,
  type SetResponse,
} from "../core/types.js";
import type {
  JmapThreadEntry,
  JmapThreadEntryCreate,
  JmapThreadEntryFilter,
  JmapThreadEntryQueryResponse,
  JmapThreadEntryUpdate,
} from "./types.js";

export const THREADS_USING = [CORE_CAPABILITY, THREADS_CAPABILITY];

const ENTRY = "ThreadEntry";

/** One window of a thread: the query and the entries it names, in thread order. */
export type JmapThreadEntryPage = {
  query: JmapThreadEntryQueryResponse;
  entries: JmapThreadEntry[];
};

/** Where a window starts: the first entry, or right after `anchor`. */
export type JmapThreadEntryWindow = { anchor?: JmapId | null; limit?: number };

export type JmapThreadEntrySetArgs = {
  create?: Record<string, JmapThreadEntryCreate>;
  update?: Record<JmapId, JmapThreadEntryUpdate>;
  destroy?: JmapId[];
};

/** What to read in the same request, after the write: a thread window, or entries by id. */
export type JmapThreadEntryReadAfter = { filter: JmapThreadEntryFilter } | { ids: JmapId[] };

export type JmapThreadEntrySetResult = {
  set: SetResponse<JmapThreadEntry>;
  /** The read after the write; null when none was asked. */
  read: JmapThreadEntryPage | null;
};

type ReadCalls = { query: string | null; get: string; calls: JmapInvocation[] };

function invocation(response: JmapResponse, name: string, callId: string): unknown {
  const found = response.methodResponses.find(([, , id]) => id === callId);
  if (!found) throw new JmapRequestError(`No response for method call ${name} (${callId})`);
  if (found[0] === "error")
    throw new JmapMethodError(name, callId, found[1] as JmapMethodErrorArgs);
  return found[1];
}

function hasRefusal(set: SetResponse<unknown>): boolean {
  return [set.notCreated, set.notUpdated, set.notDestroyed].some(
    (refused) => refused && Object.keys(refused).length > 0,
  );
}

/** `entries` in the order of `ids`; ids the get did not answer are left out. */
function inOrder(ids: readonly JmapId[], entries: readonly JmapThreadEntry[]): JmapThreadEntry[] {
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  return ids.flatMap((id) => byId.get(id) ?? []);
}

/**
 * The `ThreadEntry` methods (#3224) over one {@link JmapClient}: every comment thread, on a
 * Docs file, a task or another subject. A read is one request (query and get through `#ids`);
 * a write carries the read of what it wrote in the same request.
 */
export class JmapThreadsClient {
  readonly client: JmapClient;

  constructor(client: JmapClient) {
    this.client = client;
  }

  get accountId(): JmapId {
    return this.client.primaryAccountId(THREADS_CAPABILITY);
  }

  #readCalls(read: JmapThreadEntryReadAfter, window: JmapThreadEntryWindow = {}): ReadCalls {
    const accountId = this.accountId;
    const get = this.client.nextCallId();
    if ("ids" in read) {
      return { query: null, get, calls: [[`${ENTRY}/get`, { accountId, ids: read.ids }, get]] };
    }
    const query = this.client.nextCallId();
    const position = window.anchor ? { anchor: window.anchor, anchorOffset: 1 } : {};
    const limit = window.limit !== undefined ? { limit: window.limit } : {};
    return {
      query,
      get,
      calls: [
        [`${ENTRY}/query`, { accountId, filter: read.filter, ...position, ...limit }, query],
        [
          `${ENTRY}/get`,
          { accountId, "#ids": { resultOf: query, name: `${ENTRY}/query`, path: "/ids" } },
          get,
        ],
      ],
    };
  }

  #readPage(response: JmapResponse, calls: ReadCalls): JmapThreadEntryPage {
    // The query first: when it fails, the get's back-reference fails too, and says less.
    const query =
      calls.query === null
        ? null
        : (invocation(response, `${ENTRY}/query`, calls.query) as JmapThreadEntryQueryResponse);
    const got = invocation(response, `${ENTRY}/get`, calls.get) as GetResponse<JmapThreadEntry>;
    if (query) return { query, entries: inOrder(query.ids, got.list) };
    return {
      query: {
        accountId: got.accountId,
        queryState: got.state,
        canCalculateChanges: false,
        position: 0,
        ids: got.list.map((entry) => entry.id),
        canPost: true,
      },
      entries: got.list,
    };
  }

  /** One window of a subject's thread (ThreadEntry/query + /get in one request). */
  async page(
    filter: JmapThreadEntryFilter,
    window: JmapThreadEntryWindow = {},
    signal?: AbortSignal,
  ): Promise<JmapThreadEntryPage> {
    const calls = this.#readCalls({ filter }, window);
    const response = await this.client.request(
      calls.calls,
      THREADS_USING,
      signal ? { signal } : undefined,
    );
    return this.#readPage(response, calls);
  }

  /** The thread's `queryState` alone (a query with `limit` 1, no entries read). */
  async queryState(filter: JmapThreadEntryFilter, signal?: AbortSignal): Promise<JmapState> {
    const query = await this.client.call<JmapThreadEntryQueryResponse>(
      `${ENTRY}/query`,
      { accountId: this.accountId, filter, limit: 1 },
      { using: THREADS_USING, signal },
    );
    return query.queryState;
  }

  /** What changed in one thread since a `queryState`; the changed entries are in `added`. */
  queryChanges(
    filter: JmapThreadEntryFilter,
    sinceQueryState: JmapState,
    signal?: AbortSignal,
  ): Promise<QueryChangesResponse> {
    return this.client.call<QueryChangesResponse>(
      `${ENTRY}/queryChanges`,
      { accountId: this.accountId, filter, sinceQueryState },
      { using: THREADS_USING, signal },
    );
  }

  /**
   * One ThreadEntry/set, and when asked the read of what it wrote in the same request. SetErrors
   * stay in `set.notCreated` / `notUpdated` / `notDestroyed` for the caller to read.
   */
  async set(
    args: JmapThreadEntrySetArgs,
    readAfter?: JmapThreadEntryReadAfter,
  ): Promise<JmapThreadEntrySetResult> {
    const setCall = this.client.nextCallId();
    const read = readAfter ? this.#readCalls(readAfter) : null;
    const response = await this.client.request(
      [[`${ENTRY}/set`, { accountId: this.accountId, ...args }, setCall], ...(read?.calls ?? [])],
      THREADS_USING,
    );
    const set = invocation(response, `${ENTRY}/set`, setCall) as SetResponse<JmapThreadEntry>;
    if (!read) return { set, read: null };
    try {
      return { set, read: this.#readPage(response, read) };
    } catch (error) {
      // A refused write explains itself; the read after it has nothing to add.
      if (hasRefusal(set)) return { set, read: null };
      throw error;
    }
  }
}
