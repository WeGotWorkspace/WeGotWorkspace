import { CORE_CAPABILITY, type JmapInvocation, type JmapResponse } from "./types.js";

/**
 * Joins identical JMAP reads of separate clients, so a view open sends each
 * read once. Several modules of one view each own a `JmapClient` (an inbound
 * adapter must, for its own `/changes` cursor) and ask for the same
 * `Calendar/get` or top-level `FileNode/query` within a moment of each other.
 * With one cache shared by those clients, the second asker joins the request
 * in flight, or reuses its answer for `keepMs`.
 *
 * Only calls made of `/get` and `/query` methods are shared: they answer the
 * same for the same arguments. A write (any method but a read) passes through
 * and drops, before and after it, every kept read that shares a capability
 * with it besides core: a chat write leaves a kept `Calendar/get` alone. A pushed state drops what it
 * may have made stale ({@link JmapReadCache.applyPush}), so a read after a
 * change always asks the server. Each asker gets its own copy with its own
 * method call ids, and records the states in it on its own client as before.
 * A push heard while a read is in flight does not make a later asker send its
 * own read at once: it waits for the answer and uses it if that answer already
 * holds the pushed state (the push stream's first answer names every type).
 */
export type JmapReadCacheOptions = {
  keepMs: number;
  now?: () => number;
};

type Entry = {
  using: readonly string[];
  methodCalls: readonly JmapInvocation[];
  promise: Promise<JmapResponse>;
  /** When the answer arrived; null while in flight. */
  at: number | null;
  response: JmapResponse | null;
  /**
   * Pushes heard while in flight. A later asker waits for the answer and uses
   * it only if it proves current for each; otherwise it sends its own read.
   */
  pushes: Record<string, Record<string, string>>[];
  /** A write dropped it: never kept again. */
  dropped: boolean;
};

type PushedStates = Record<string, Record<string, string>>;

const SHARED_METHOD = /\/(get|query)$/;
/** Methods that change nothing on the server: they never drop what is kept. */
const READ_METHOD =
  /\/(get|query|changes|queryChanges)$|^(TeamMember\/getAvailability|Notification\/localAck)$/;

export function isSharedRead(methodCalls: readonly JmapInvocation[]): boolean {
  return methodCalls.length > 0 && methodCalls.every(([name]) => SHARED_METHOD.test(name));
}

export function isReadOnly(methodCalls: readonly JmapInvocation[]): boolean {
  return methodCalls.every(([name]) => READ_METHOD.test(name));
}

function typeOf(method: string): string {
  return method.slice(0, method.indexOf("/"));
}

export class JmapReadCache {
  #options: JmapReadCacheOptions;
  #entries = new Map<string, Entry>();

  constructor(options: JmapReadCacheOptions) {
    this.#options = options;
  }

  #now(): number {
    return (this.#options.now ?? Date.now)();
  }

  /**
   * The answer to `methodCalls`: joined, kept, or sent with `send`. The caller
   * checks {@link isSharedRead} first. `headers` (a traffic class) are part of
   * what makes two reads the same.
   */
  async read(
    using: readonly string[],
    methodCalls: readonly JmapInvocation[],
    send: () => Promise<JmapResponse>,
    headers?: Readonly<Record<string, string>>,
  ): Promise<JmapResponse> {
    const key = requestKey(using, methodCalls, headers);
    let entry = this.#entries.get(key);
    if (entry && entry.at !== null && this.#now() - entry.at >= this.#options.keepMs) {
      this.#entries.delete(key);
      entry = undefined;
    }
    const joinedAfterPush = entry !== undefined && entry.at === null && entry.pushes.length > 0;
    entry ??= this.#start(key, using, methodCalls, send);
    const shared = await entry.promise;
    if (joinedAfterPush && !entry.pushes.every((pushed) => isCurrentFor(entry, pushed))) {
      // Asked after a push the answer turned out older than: ask again (or join
      // whoever already does).
      return this.read(using, methodCalls, send, headers);
    }
    return forCaller(
      shared,
      entry.methodCalls.map(([, , id]) => id),
      methodCalls.map(([, , id]) => id),
    );
  }

  #start(
    key: string,
    using: readonly string[],
    methodCalls: readonly JmapInvocation[],
    send: () => Promise<JmapResponse>,
  ): Entry {
    const created: Entry = {
      using,
      methodCalls,
      promise: send(),
      at: null,
      response: null,
      pushes: [],
      dropped: false,
    };
    this.#entries.set(key, created);
    created.promise.then(
      (response) => {
        created.response = response;
        this.#settle(key, created);
      },
      () => {
        if (this.#entries.get(key) === created) this.#entries.delete(key);
      },
    );
    return created;
  }

  /** The answer arrived: keep it if no write dropped it and it is current for every push heard. */
  #settle(key: string, entry: Entry): void {
    this.#dropDisagreeing(key, entry);
    if (this.#entries.get(key) !== entry) return;
    const keep =
      this.#options.keepMs > 0 &&
      !entry.dropped &&
      entry.pushes.every((pushed) => isCurrentFor(entry, pushed));
    if (keep) entry.at = this.#now();
    else this.#entries.delete(key);
  }

  /**
   * A new answer that disagrees with a kept one shows one of them is stale:
   * the kept one goes, so asking again asks the server. They disagree on a
   * type's `/get` state in an account, or on the `queryState` of the same
   * query (another page of it). A listing that restarts because its pages
   * moved needs this to get a fresh first page.
   */
  #dropDisagreeing(key: string, entry: Entry): void {
    const states = stateMarks(entry);
    if (states.size === 0) return;
    for (const [otherKey, other] of this.#entries) {
      if (otherKey === key || !other.response) continue;
      for (const [mark, state] of stateMarks(other)) {
        const seen = states.get(mark);
        if (seen !== undefined && seen !== state) {
          this.#entries.delete(otherKey);
          break;
        }
      }
    }
  }

  /**
   * Forget the shared reads a write with `using` may have made stale: those
   * sharing a capability with it besides core. Without `using`, or for a write
   * that names only core, forget every one. The next read of each asks the server.
   */
  invalidate(using?: readonly string[]): void {
    const touched = using?.filter((capability) => capability !== CORE_CAPABILITY) ?? [];
    for (const [key, entry] of this.#entries) {
      if (touched.length > 0 && !entry.using.some((capability) => touched.includes(capability))) {
        continue;
      }
      entry.dropped = true;
      this.#entries.delete(key);
    }
  }

  /**
   * A pushed state per account and type (RFC 8620 §7.1). A kept answer stays
   * only where it is provably current: for each pushed type it reads, it holds
   * that type's `/get` with the same state. A read still in flight records the
   * push; its answer is used and kept only if it proves current for it.
   */
  applyPush(changed: PushedStates): void {
    for (const [key, entry] of this.#entries) {
      if (entry.response) {
        if (!isCurrentFor(entry, changed)) this.#entries.delete(key);
        continue;
      }
      if (readsPushedType(entry, changed)) entry.pushes.push(changed);
    }
  }
}

/** Fields of a `/query` that pick a page; without them two pages are the same query. */
const PAGE_ARGS = new Set(["position", "anchor", "anchorOffset", "limit", "calculateTotal"]);

/** The states an answer holds: per account and type (`/get`), per query (`/query`, any page). */
function stateMarks(entry: Entry): Map<string, string> {
  const marks = new Map<string, string>();
  if (!entry.response) return marks;
  const asked = new Map(entry.methodCalls.map(([, args, id]) => [id, args]));
  for (const [name, args, id] of entry.response.methodResponses) {
    const accountId = args.accountId ?? asked.get(id)?.accountId;
    if (typeof accountId !== "string") continue;
    if (name.endsWith("/get") && typeof args.state === "string") {
      marks.set(JSON.stringify(["get", accountId, typeOf(name)]), args.state);
    } else if (name.endsWith("/query") && typeof args.queryState === "string") {
      const query = Object.entries(asked.get(id) ?? {}).filter(([arg]) => !PAGE_ARGS.has(arg));
      query.sort(([a], [b]) => a.localeCompare(b));
      marks.set(JSON.stringify(["query", typeOf(name), query]), args.queryState);
    }
  }
  return marks;
}

function pushedStateFor(
  changed: PushedStates,
  [name, args]: JmapInvocation,
): string | null | undefined {
  // A call without an account id cannot be matched: count it as touched by any push.
  if (typeof args.accountId !== "string") return null;
  return changed[args.accountId]?.[typeOf(name)];
}

function readsPushedType(entry: Entry, changed: PushedStates): boolean {
  return entry.methodCalls.some((call) => pushedStateFor(changed, call) !== undefined);
}

function isCurrentFor(entry: Entry, changed: PushedStates): boolean {
  for (const call of entry.methodCalls) {
    const pushed = pushedStateFor(changed, call);
    if (pushed === undefined) continue;
    if (pushed === null || !entry.response) return false;
    const type = typeOf(call[0]);
    const current = entry.response.methodResponses.some(
      ([answer, answerArgs]) =>
        answer === `${type}/get` &&
        answerArgs.accountId === call[1].accountId &&
        answerArgs.state === pushed,
    );
    if (!current) return false;
  }
  return true;
}

/** Call ids differ per client; the key names a call by its place in the request. */
function requestKey(
  using: readonly string[],
  methodCalls: readonly JmapInvocation[],
  headers?: Readonly<Record<string, string>>,
): string {
  const index = new Map(methodCalls.map(([, , id], i) => [id, i]));
  return JSON.stringify([
    using,
    headers ? Object.entries(headers).sort(([a], [b]) => a.localeCompare(b)) : [],
    methodCalls.map(([name, args]) => [name, withIndexedReferences(args, index)]),
  ]);
}

/** A back-reference (`#ids: { resultOf: "c3" }`) names its call by place, not by id. */
function withIndexedReferences(value: unknown, index: Map<string, number>): unknown {
  if (Array.isArray(value)) return value.map((item) => withIndexedReferences(item, index));
  if (!value || typeof value !== "object") return value;
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    out[key] =
      key === "resultOf" && typeof item === "string" && index.has(item)
        ? `#${index.get(item)}`
        : withIndexedReferences(item, index);
  }
  return out;
}

/** A copy of the shared answer with the caller's own call ids. */
function forCaller(
  shared: JmapResponse,
  sharedIds: readonly string[],
  callerIds: readonly string[],
): JmapResponse {
  const copy = structuredClone(shared);
  if (sharedIds.every((id, i) => id === callerIds[i])) return copy;
  const toCaller = new Map(sharedIds.map((id, i) => [id, callerIds[i] ?? id]));
  copy.methodResponses = copy.methodResponses.map(
    ([name, args, id]) => [name, args, toCaller.get(id) ?? id] as JmapInvocation,
  );
  return copy;
}
