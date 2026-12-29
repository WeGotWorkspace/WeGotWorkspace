import { JmapMethodError } from "../core/errors.js";
import { getInChunks, maxObjectsInGet } from "../core/get-chunks.js";
import type { JmapClient } from "../core/JmapClient.js";
import type {
  ChangesResponse,
  GetResponse,
  JmapId,
  JmapInvocation,
  JmapMethodErrorArgs,
} from "../core/types.js";

/** Safety cap on `hasMoreChanges` follow-ups inside one round. */
export const MAX_CHANGES_PAGES = 20;

/** What one type changed over a round: records to upsert and ids to remove. */
export type RoundTypeResult<T> = {
  /** Created or updated records, in server order, each id once; none of them destroyed. */
  records: T[];
  /** Destroyed ids, each once. */
  destroyed: JmapId[];
};

type Accumulated = {
  created: Set<JmapId>;
  updated: Set<JmapId>;
  destroyed: Set<JmapId>;
  records: Map<JmapId, unknown>;
};

type ChangesRoundOptions = {
  client: JmapClient;
  accountId: JmapId;
  using: string[];
  /** Types in the order their results are wanted, e.g. channels before messages. */
  types: readonly string[];
  /** A `properties` list for a type's gets (RFC 8620 §5.1); a type without one gets every property. */
  properties?: Readonly<Record<string, readonly string[]>>;
  /**
   * More calls for the round's first request, answered in {@link ChangesRound.extra} by
   * call id: what the caller needs read with the delta costs no request of its own.
   */
  extraCalls?: readonly JmapInvocation[];
};

/** A round's records per type, and the answers to its {@link ChangesRoundOptions.extraCalls}. */
export type ChangesRound = Map<string, RoundTypeResult<unknown>> & {
  extra?: Map<string, JmapInvocation>;
};

function fail(name: string, callId: string, args: Record<string, unknown>): never {
  throw new JmapMethodError(name, callId, args as JmapMethodErrorArgs);
}

/**
 * One `/changes` round for several types in **one** JMAP request (#2986).
 * For each type with a stored state: `T/changes`, then `T/get` for its
 * `created` and its `updated` ids through result references (RFC 8620 §3.7).
 * Before, a round sent `/changes` and `/get` per type as separate requests:
 * four for Chat. The result is the same; the golden test compares both.
 *
 * - `maxChanges` is the server's `maxObjectsInGet`, so each referenced get
 *   fits. A type whose server ignores `maxChanges` and answers a get with
 *   `requestTooLarge` falls back to chunked gets for that type.
 * - `hasMoreChanges` sends one more request for the types that have more,
 *   up to {@link MAX_CHANGES_PAGES}.
 * - Each `/changes` moves the client's stored state, like the old calls did.
 *   A `/changes` error (e.g. `cannotCalculateChanges`) throws
 *   {@link JmapMethodError}, so the adapter re-lists as before.
 * - A type without a stored state is skipped (no cursor yet).
 */
export async function pullChangesRound(options: ChangesRoundOptions): Promise<ChangesRound> {
  const { client, accountId, using, types } = options;
  const getArgs = (type: string): Record<string, unknown> => {
    const properties = options.properties?.[type];
    return properties ? { accountId, properties: [...properties] } : { accountId };
  };
  const maxChanges = maxObjectsInGet(client.session);
  const results = new Map<string, Accumulated>();
  let pending = types.filter((type) => client.getState(accountId, type) !== undefined);
  const extraCalls = [...(options.extraCalls ?? [])];
  const extra = new Map<string, JmapInvocation>();
  for (const type of pending) {
    results.set(type, {
      created: new Set(),
      updated: new Set(),
      destroyed: new Set(),
      records: new Map(),
    });
  }

  for (
    let page = 0;
    page < MAX_CHANGES_PAGES && (pending.length > 0 || (page === 0 && extraCalls.length > 0));
    page++
  ) {
    const calls: JmapInvocation[] = [];
    const ids = new Map<string, { changes: string; created: string; updated: string }>();
    for (const type of pending) {
      const changesName = `${type}/changes`;
      const changes = client.nextCallId();
      const created = client.nextCallId();
      const updated = client.nextCallId();
      ids.set(type, { changes, created, updated });
      calls.push(
        [
          changesName,
          { accountId, sinceState: client.getState(accountId, type), maxChanges },
          changes,
        ],
        [
          `${type}/get`,
          { ...getArgs(type), "#ids": { resultOf: changes, name: changesName, path: "/created" } },
          created,
        ],
        [
          `${type}/get`,
          { ...getArgs(type), "#ids": { resultOf: changes, name: changesName, path: "/updated" } },
          updated,
        ],
      );
    }
    if (page === 0) calls.push(...extraCalls);
    const response = await client.request(calls, using);
    const byId = new Map(response.methodResponses.map((r) => [r[2], r] as const));
    if (page === 0) {
      for (const [, , callId] of extraCalls) {
        const answer = byId.get(callId);
        if (answer) extra.set(callId, answer);
      }
    }

    const more: string[] = [];
    for (const type of pending) {
      const callIds = ids.get(type)!;
      const acc = results.get(type)!;
      const changesResponse = byId.get(callIds.changes);
      if (!changesResponse) fail(`${type}/changes`, callIds.changes, { type: "serverFail" });
      if (changesResponse[0] === "error")
        fail(`${type}/changes`, callIds.changes, changesResponse[1]);
      const changes = changesResponse[1] as unknown as ChangesResponse;
      for (const id of changes.created) acc.created.add(id);
      for (const id of changes.updated) acc.updated.add(id);
      for (const id of changes.destroyed) acc.destroyed.add(id);
      for (const [callId, wanted] of [
        [callIds.created, changes.created],
        [callIds.updated, changes.updated],
      ] as const) {
        for (const record of await readGet(
          client,
          getArgs(type),
          using,
          type,
          byId.get(callId),
          callId,
          wanted,
        )) {
          acc.records.set((record as { id: JmapId }).id, record);
        }
      }
      client.setState(accountId, type, changes.newState);
      if (changes.hasMoreChanges) more.push(type);
    }
    pending = more;
  }

  const out: ChangesRound = new Map<string, RoundTypeResult<unknown>>();
  if (extraCalls.length > 0) out.extra = extra;
  for (const [type, acc] of results) {
    out.set(type, {
      records: [...acc.records.entries()]
        .filter(([id]) => !acc.destroyed.has(id))
        .map(([, record]) => record),
      destroyed: [...acc.destroyed],
    });
  }
  return out;
}

/** The records of one referenced get; a get too large for the server goes again in chunks. */
async function readGet(
  client: JmapClient,
  getArgs: Record<string, unknown>,
  using: string[],
  type: string,
  invocation: JmapInvocation | undefined,
  callId: string,
  wanted: readonly JmapId[],
): Promise<unknown[]> {
  if (wanted.length === 0) return [];
  const name = `${type}/get`;
  if (!invocation) fail(name, callId, { type: "serverFail" });
  if (invocation[0] !== "error") return (invocation[1] as unknown as GetResponse<unknown>).list;
  if (invocation[1].type !== "requestTooLarge") fail(name, callId, invocation[1]);
  const chunked = await getInChunks([...wanted], maxObjectsInGet(client.session), (pageIds) =>
    client.call<GetResponse<unknown>>(name, { ...getArgs, ids: pageIds }, using),
  );
  return chunked.list;
}
