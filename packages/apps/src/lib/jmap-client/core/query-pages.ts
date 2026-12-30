import { JmapRequestError } from "./errors.js";
import { invocationArgs } from "./fetch-all.js";
import type { JmapClient } from "./JmapClient.js";
import type { JmapId, JmapInvocation, JmapResponse, JmapState, QueryResponse } from "./types.js";

/** A listing whose `queryState` moved between pages is started again this often. */
const MAX_WALK_ATTEMPTS = 3;

export type QueryPageOptions = {
  accountId: JmapId;
  /** The JMAP type, e.g. `ChatChannel`: calls `ChatChannel/query` and `ChatChannel/get`. */
  type: string;
  using: string[];
  filter?: Record<string, unknown>;
  /** Ids per page; also the most objects one page's `/get` returns. */
  limit: number;
  signal?: AbortSignal;
};

/** One page of a `/query` (paging rule #3134): its ids, their objects and the total. */
export type QueryPage<T> = {
  ids: JmapId[];
  list: T[];
  position: number;
  total: number;
  queryState: JmapState;
  /** The `/get` state of the page's objects. */
  state: JmapState;
  /** The whole answer, for the extra calls sent with the page. */
  response: JmapResponse;
};

/**
 * One page in one request: `T/query` with `position`/`limit` and `T/get` by result
 * reference, plus any `extraCalls` the caller wants answered in the same request.
 */
export async function readQueryPage<T>(
  client: JmapClient,
  options: QueryPageOptions,
  position: number,
  extraCalls: JmapInvocation[] = [],
): Promise<QueryPage<T>> {
  const { accountId, type, using } = options;
  const queryCall = client.nextCallId();
  const getCall = client.nextCallId();
  const query = `${type}/query`;
  const response = await client.request(
    [
      [
        query,
        {
          accountId,
          ...(options.filter ? { filter: options.filter } : {}),
          position,
          limit: options.limit,
        },
        queryCall,
      ],
      [
        `${type}/get`,
        { accountId, "#ids": { resultOf: queryCall, name: query, path: "/ids" } },
        getCall,
      ],
      ...extraCalls,
    ],
    using,
    options.signal ? { signal: options.signal } : undefined,
  );
  const page = invocationArgs<QueryResponse>(response, query, queryCall);
  const got = invocationArgs<{ list: T[]; state: JmapState }>(response, `${type}/get`, getCall);
  return {
    ids: page.ids,
    list: got.list,
    position: page.position,
    total: page.total ?? page.position + page.ids.length,
    queryState: page.queryState,
    state: got.state,
    response,
  };
}

export type QueryWalk<T> = {
  list: T[];
  total: number;
  /** The `/get` state of the first page: changes after it come with the next `/changes`. */
  state: JmapState;
  /** The first page's answer, with the `extraCalls`' answers. */
  first: JmapResponse;
};

/**
 * Every page of a listing, one request per page, each handed to `onPage` as it
 * arrives (a list can show its first page before the rest). `extraCalls` go with the
 * first page. When the `queryState` moves between pages, the walk starts again, so no
 * id is skipped or doubled.
 */
export async function walkQueryPages<T>(
  client: JmapClient,
  options: QueryPageOptions,
  onPage?: (page: QueryPage<T>) => Promise<void> | void,
  extraCalls: JmapInvocation[] = [],
): Promise<QueryWalk<T>> {
  for (let attempt = 1; attempt <= MAX_WALK_ATTEMPTS; attempt++) {
    const first = await readQueryPage<T>(client, options, 0, extraCalls);
    await onPage?.(first);
    const list = [...first.list];
    let page = first;
    let moved = false;
    while (page.ids.length > 0 && page.position + page.ids.length < page.total) {
      page = await readQueryPage<T>(client, options, page.position + page.ids.length);
      if (page.queryState !== first.queryState) {
        moved = true;
        break;
      }
      await onPage?.(page);
      list.push(...page.list);
    }
    if (!moved) return { list, total: first.total, state: first.state, first: first.response };
  }
  throw new JmapRequestError(`${options.type}/query kept changing while it was paged`);
}
