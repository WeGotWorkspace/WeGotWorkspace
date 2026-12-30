import { withCallerSignal } from "@/lib/jmap-client/core/caller-signal";

/**
 * One request per tab for a read several modules ask for at the same moment
 * (a view open: the bootstrap, the sidebar and the offline sync each want the
 * same list). A read already in flight is joined, and its answer is kept for
 * `keepMs` for the signed-in account it was read for. A write that changes the
 * answer calls `invalidate()`, so the next read asks the server.
 *
 * Unlike `createSharedAccountRead` nothing is stored or shared across tabs:
 * these answers change with what the user does, and a few seconds of keeping
 * only joins the reads of one open. A failed read is never kept.
 */
export type TabSharedRead<T> = {
  /** The shared answer. `signal` aborts this caller's wait, not the request others joined. */
  read: (opts?: { signal?: AbortSignal }) => Promise<T>;
  /** Drop the kept answer; a read in flight still answers who joined it but is not kept. */
  invalidate: () => void;
  /** Run a write that changes the answer: dropped before it, and after it (reads made meanwhile). */
  afterWrite: <R>(write: () => Promise<R>) => Promise<R>;
};

export type TabSharedReadOptions<T> = {
  load: () => Promise<T>;
  /** Whose answer this is (the signed-in account); a change of account never reuses one. */
  identity: () => string;
  /** How long an answer is reused after it arrived. 0 joins only reads in flight. */
  keepMs: number;
  /**
   * The answer can change through another tab or person: a pushed state drops
   * it ({@link invalidateTabReadsOnPush}), so a reload after a push asks the server.
   */
  dropOnPush?: boolean;
  now?: () => number;
};

/** Long enough to join the reads of one view open, short enough to never feel stale. */
export const TAB_READ_KEEP_MS = 3_000;

const droppedOnPush = new Set<TabSharedRead<unknown>>();
/** Every read and cache of the tab, for {@link resetTabReadsForTests}. */
const allReads = new Set<{ invalidate: () => void }>();

/** Register another per-tab cache (the JMAP read cache) for the test reset. */
export function registerTabReadForTests(read: { invalidate: () => void }): void {
  allReads.add(read);
}

/** Unit tests only: forget every shared answer, so one test never sees another's. */
export function resetTabReadsForTests(): void {
  for (const read of allReads) read.invalidate();
}

/** A pushed state arrived: drop every answer that can change through others. */
export function invalidateTabReadsOnPush(): void {
  for (const read of droppedOnPush) read.invalidate();
}

export function createTabSharedRead<T>(options: TabSharedReadOptions<T>): TabSharedRead<T> {
  const now = options.now ?? Date.now;
  let kept: { identity: string; at: number; value: T } | null = null;
  let inflight: { identity: string; promise: Promise<T> } | null = null;
  /** Bumped by `invalidate`, so a read that started before it is not kept. */
  let generation = 0;

  const start = (identity: string): Promise<T> => {
    if (inflight && inflight.identity === identity) return inflight.promise;
    const startedAt = generation;
    const promise = options.load();
    const entry = { identity, promise };
    inflight = entry;
    promise.then(
      (value) => {
        if (inflight === entry) inflight = null;
        if (startedAt === generation && options.keepMs > 0) {
          kept = { identity, at: now(), value };
        }
      },
      () => {
        if (inflight === entry) inflight = null;
      },
    );
    return promise;
  };

  const shared: TabSharedRead<T> = {
    read(opts) {
      const identity = options.identity();
      if (kept && kept.identity === identity && now() - kept.at < options.keepMs) {
        return Promise.resolve(kept.value);
      }
      return withCallerSignal(start(identity), opts?.signal);
    },
    invalidate() {
      generation += 1;
      kept = null;
      inflight = null;
    },
    async afterWrite(write) {
      shared.invalidate();
      try {
        return await write();
      } finally {
        shared.invalidate();
      }
    },
  };
  if (options.dropOnPush) droppedOnPush.add(shared as TabSharedRead<unknown>);
  allReads.add(shared);
  return shared;
}
