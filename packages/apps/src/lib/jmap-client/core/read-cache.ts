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
   * Pushes heard while in flight. The entry is set aside meanwhile (new askers
   * send their own read) and comes back when its answer proves current for each.
   */
  pushes: Record<string, Record<string, string>>[];
  /** A write dropped it: never kept again. */
  dropped: boolean;
};

type PushedStates = Record<string, Record<string, string>>;

const SHARED_METHOD = /\/(get|query)$/;
/** Methods that change nothing on the server: they never drop what is kept. */
const READ_METHOD = /\/(get|query|changes|queryChanges)$/;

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
  /** Reads in flight that a push set aside, by key. */
  #setAside = new Map<string, Set<Entry>>();

  constructor(options: JmapReadCacheOptions) {
    this.#options = options;
  }

  #now(): number {
    return (this.#options.now ?? Date.now)();
  }

  /**
   * The answer to `methodCalls`: joined, kept, or sent with `send`. The caller
   * checks {@link isSharedRead} first.
   */
  async read(
    using: readonly string[],
    methodCalls: readonly JmapInvocation[],
    send: () => Promise<JmapResponse>,
  ): Promise<JmapResponse> {
    const key = requestKey(using, methodCalls);
    let entry = this.#entries.get(key);
    if (entry && entry.at !== null && this.#now() - entry.at >= this.#options.keepMs) {
      this.#entries.delete(key);
      entry = undefined;
    }
    if (!entry) {
      entry = this.#start(key, using, methodCalls, send);
    }
    const shared = await entry.promise;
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
        this.#setAside.get(key)?.delete(created);
        if (this.#entries.get(key) === created) this.#entries.delete(key);
      },
    );
    return created;
  }

  /** The answer arrived: keep it, bring it back after a push it proves current for, or drop it. */
  #settle(key: string, entry: Entry): void {
    const aside = this.#setAside.get(key);
    const wasSetAside = aside?.delete(entry) ?? false;
    if (aside?.size === 0) this.#setAside.delete(key);
    const keep =
      this.#options.keepMs > 0 &&
      !entry.dropped &&
      entry.pushes.every((pushed) => isCurrentFor(entry, pushed));
    if (wasSetAside) {
      // A newer read of the same thing owns the key now; it answers its own askers.
      if (keep && !this.#entries.has(key)) {
        entry.at = this.#now();
        this.#entries.set(key, entry);
      }
      return;
    }
    if (this.#entries.get(key) !== entry) return;
    if (keep) entry.at = this.#now();
    else this.#entries.delete(key);
  }

  /**
   * Forget the shared reads a write with `using` may have made stale: those
   * sharing a capability with it besides core. Without `using`, or for a write
   * that names only core, forget every one. The next read of each asks the server.
   */
  invalidate(using?: readonly string[]): void {
    const touched = using?.filter((capability) => capability !== CORE_CAPABILITY) ?? [];
    const stale = (entry: Entry) =>
      touched.length === 0 || entry.using.some((capability) => touched.includes(capability));
    for (const [key, entry] of this.#entries) {
      if (!stale(entry)) continue;
      entry.dropped = true;
      this.#entries.delete(key);
    }
    for (const [key, set] of this.#setAside) {
      for (const entry of set) {
        if (!stale(entry)) continue;
        entry.dropped = true;
        set.delete(entry);
      }
      if (set.size === 0) this.#setAside.delete(key);
    }
  }

  /**
   * A pushed state per account and type (RFC 8620 §7.1). A kept answer stays
   * only where it is provably current: for each pushed type it reads, it holds
   * that type's `/get` with the same state. A read still in flight is set
   * aside until its answer shows whether it is current.
   */
  applyPush(changed: PushedStates): void {
    for (const set of this.#setAside.values()) for (const entry of set) entry.pushes.push(changed);
    for (const [key, entry] of this.#entries) {
      if (entry.response) {
        if (!isCurrentFor(entry, changed)) this.#entries.delete(key);
        continue;
      }
      if (!readsPushedType(entry, changed)) continue;
      entry.pushes.push(changed);
      this.#entries.delete(key);
      const aside = this.#setAside.get(key) ?? new Set<Entry>();
      aside.add(entry);
      this.#setAside.set(key, aside);
    }
  }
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
function requestKey(using: readonly string[], methodCalls: readonly JmapInvocation[]): string {
  const index = new Map(methodCalls.map(([, , id], i) => [id, i]));
  return JSON.stringify([
    using,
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
