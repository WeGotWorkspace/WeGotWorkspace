/**
 * The in-memory IndexedDB behind an app in mode `off` (#2642). It is `fake-indexeddb`, loaded
 * only when a memory database is first opened, so a device whose apps are all `full` or `lean`
 * never downloads it. Dexie needs a factory when the database object is built, long before the
 * first query, so a thin deferred factory stands in: its `open` waits for the module, then
 * forwards the request. Everything else Dexie calls runs after the open and finds it loaded.
 */

type Backend = {
  factory: IDBFactory;
  keyRange: typeof IDBKeyRange;
};

let backend: Backend | null = null;
let loading: Promise<void> | null = null;

function load(): Promise<Backend> {
  loading ??= import("fake-indexeddb").then((module) => {
    backend = { factory: new module.IDBFactory(), keyRange: module.IDBKeyRange };
  });
  // Read the backend after the load: a reset swaps it for a fresh one.
  return loading.then(loaded);
}

function loaded(): Backend {
  if (!backend) throw new Error("The in-memory IndexedDB is not loaded yet.");
  return backend;
}

type RequestHandlers = Pick<
  IDBOpenDBRequest,
  "onsuccess" | "onerror" | "onupgradeneeded" | "onblocked"
>;

const deferredFactory = {
  open(name: string, version?: number): IDBOpenDBRequest {
    const proxy = {
      onsuccess: null,
      onerror: null,
      onupgradeneeded: null,
      onblocked: null,
      result: undefined as unknown,
      error: null as unknown,
      transaction: null as unknown,
      readyState: "pending",
      source: null,
    } as unknown as IDBOpenDBRequest & RequestHandlers;
    void load().then(
      ({ factory }) => {
        const real = factory.open(name, version);
        const forward = (type: keyof RequestHandlers) => (event: Event) => {
          Object.assign(proxy, {
            result: real.readyState === "done" ? real.result : proxy.result,
            transaction: real.transaction,
            readyState: real.readyState,
          });
          if (type === "onupgradeneeded") Object.assign(proxy, { result: real.result });
          const handler = proxy[type] as ((event: Event) => void) | null;
          handler?.call(proxy, event);
        };
        real.onsuccess = forward("onsuccess");
        real.onerror = (event) => {
          Object.assign(proxy, { error: real.error });
          forward("onerror")(event);
        };
        real.onupgradeneeded = forward("onupgradeneeded");
        real.onblocked = forward("onblocked");
      },
      (error: unknown) => {
        Object.assign(proxy, { error });
        (proxy.onerror as ((event: Event) => void) | null)?.call(proxy, new Event("error"));
      },
    );
    return proxy;
  },
  deleteDatabase: (name: string) => loaded().factory.deleteDatabase(name),
  databases: async () => (await load()).factory.databases(),
  cmp: (a: unknown, b: unknown) => loaded().factory.cmp(a, b),
} as unknown as IDBFactory;

const deferredKeyRange = {
  bound: (...args: Parameters<typeof IDBKeyRange.bound>) => loaded().keyRange.bound(...args),
  lowerBound: (...args: Parameters<typeof IDBKeyRange.lowerBound>) =>
    loaded().keyRange.lowerBound(...args),
  upperBound: (...args: Parameters<typeof IDBKeyRange.upperBound>) =>
    loaded().keyRange.upperBound(...args),
  only: (...args: Parameters<typeof IDBKeyRange.only>) => loaded().keyRange.only(...args),
} as unknown as typeof IDBKeyRange;

export function memoryIndexedDbOptions(): {
  indexedDB: IDBFactory;
  IDBKeyRange: typeof IDBKeyRange;
} {
  return { indexedDB: deferredFactory, IDBKeyRange: deferredKeyRange };
}

/** Drops the loaded factory, and with it everything the memory databases held. Tests only. */
export function resetMemoryIndexedDbForTests(): void {
  backend = backend
    ? { ...backend, factory: new (backend.factory.constructor as new () => IDBFactory)() }
    : null;
}
