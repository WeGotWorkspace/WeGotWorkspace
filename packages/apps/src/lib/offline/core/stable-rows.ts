/**
 * Keeps the identity of rows that did not change when synced data lands (#3270).
 *
 * A paced background download lands one page at a time, and every reader re-reads
 * the whole cache after each page. Without these helpers each re-read hands React a
 * fresh object for every row, so memoised rows, `useMemo` and derived display fields
 * all run again for thousands of rows that are the same as before.
 *
 * - {@link createMirrorRowParser} parses a cached JSON row once per stored version:
 *   the same stored string gives the same object to every reader in this tab.
 * - {@link shareUnchanged} merges a new value into the previous one, keeping each
 *   unchanged object, array, Set or row, and the previous value itself when nothing
 *   changed (so a `setState` with it does not render).
 * - {@link memoPerRecord} caches a value derived from one row per row version: a
 *   row that changed is a new object, so its entry is computed again.
 *
 * Rows handed out by these helpers are shared between readers: treat them as
 * read-only, as React state already is.
 */

type PlainObject = Record<string, unknown>;

function isPlainObject(value: unknown): value is PlainObject {
  if (value === null || typeof value !== "object") return false;
  const proto = Object.getPrototypeOf(value) as unknown;
  return proto === Object.prototype || proto === null;
}

/** A string `id` when the value is a row that has one: arrays of rows are matched by it. */
function rowId(value: unknown): string | undefined {
  if (!isPlainObject(value)) return undefined;
  const id = value.id;
  return typeof id === "string" ? id : undefined;
}

function shareArray(prev: readonly unknown[], next: readonly unknown[]): readonly unknown[] {
  // Rows with an id are matched by it, so a row inserted or removed above another
  // does not change the identity of the rows below it.
  const prevById = new Map<string, unknown>();
  for (const item of prev) {
    const id = rowId(item);
    if (id !== undefined) prevById.set(id, item);
  }
  let same = prev.length === next.length;
  const out = new Array<unknown>(next.length);
  for (let i = 0; i < next.length; i += 1) {
    const item = next[i];
    const id = rowId(item);
    // A row with an id is only ever shared with the previous row of the same id.
    const before = id === undefined ? prev[i] : prevById.get(id);
    const shared = before === undefined ? item : shareUnchanged(before, item);
    out[i] = shared;
    if (same && shared !== prev[i]) same = false;
  }
  return same ? prev : out;
}

function shareObject(prev: PlainObject, next: PlainObject): PlainObject {
  const nextKeys = Object.keys(next);
  let same = nextKeys.length === Object.keys(prev).length;
  let reused = false;
  const out: PlainObject = {};
  for (const key of nextKeys) {
    const had = Object.prototype.hasOwnProperty.call(prev, key);
    const shared = had ? shareUnchanged(prev[key], next[key]) : next[key];
    // defineProperty: a JSON-parsed own "__proto__" key must stay an own entry.
    Object.defineProperty(out, key, {
      value: shared,
      enumerable: true,
      writable: true,
      configurable: true,
    });
    if (shared !== next[key]) reused = true;
    if (same && (!had || shared !== prev[key])) same = false;
  }
  if (same) return prev;
  return reused ? out : next;
}

function sameSetMembers(prev: ReadonlySet<unknown>, next: ReadonlySet<unknown>): boolean {
  if (prev.size !== next.size) return false;
  for (const member of next) if (!prev.has(member)) return false;
  return true;
}

/**
 * `next`, with every part that deep-equals the same part of `prev` replaced by the
 * `prev` part: plain objects and arrays are compared member by member (arrays of rows
 * by row `id`), Sets by members, anything else with `Object.is`. Returns `prev` itself
 * when the two are equal.
 */
export function shareUnchanged<T>(prev: T, next: T): T {
  if (Object.is(prev, next)) return prev;
  if (Array.isArray(prev) && Array.isArray(next)) {
    return shareArray(prev, next) as T;
  }
  if (prev instanceof Set && next instanceof Set) {
    return (sameSetMembers(prev, next) ? prev : next) as T;
  }
  if (isPlainObject(prev) && isPlainObject(next)) {
    return shareObject(prev, next) as T;
  }
  return next;
}

/** A row whose `data` holds one entity as JSON (the offline mirror tables). */
type JsonRow = { data: string };

export type MirrorRowParser = <TEntity>(rows: readonly JsonRow[]) => TEntity[];

/**
 * A parser for one mirror table: a row whose stored JSON is unchanged since the last
 * read comes back as the same object, without parsing it again. It remembers the
 * rows of the last read only, so a deleted row is not kept alive.
 */
export function createMirrorRowParser(): MirrorRowParser {
  let lastRead = new Map<string, unknown>();
  return <TEntity>(rows: readonly JsonRow[]): TEntity[] => {
    const thisRead = new Map<string, unknown>();
    const entities = rows.map((row) => {
      const known = thisRead.get(row.data) ?? lastRead.get(row.data);
      const entity = known === undefined ? (JSON.parse(row.data) as unknown) : known;
      thisRead.set(row.data, entity);
      return entity as TEntity;
    });
    lastRead = thisRead;
    return entities;
  };
}

/**
 * `derive`, cached per row object. With rows that keep their identity while they are
 * unchanged ({@link createMirrorRowParser}, {@link shareUnchanged}) this is a cache per
 * row version: an edited row is a new object and is derived again.
 */
export function memoPerRecord<TRecord extends object, TValue>(
  derive: (record: TRecord) => TValue,
): (record: TRecord) => TValue {
  const cache = new WeakMap<TRecord, TValue>();
  return (record) => {
    if (cache.has(record)) return cache.get(record) as TValue;
    const value = derive(record);
    cache.set(record, value);
    return value;
  };
}
