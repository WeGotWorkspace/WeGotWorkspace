/**
 * Which items the current automatic content run will still fetch, per account,
 * so a list row only shows "syncing" for an item that is really on its way
 * (#2063 measurement 2). Drive file bodies and Docs bodies each keep one.
 *
 * The queue lives in memory: the run belongs to this tab, and a closed tab, a
 * reload or an installed app the phone stopped never leaves a stale mark behind.
 */

/** One run; only the account's current run may change its queue. */
export type ContentRunToken = { readonly username: string; readonly id: number };

export type ContentRunQueue = {
  /** Starts a run for `paths`, replacing any earlier run's queue for this account. */
  begin: (username: string, paths: readonly string[]) => ContentRunToken;
  /** True while `token` is still the account's current run. */
  isCurrent: (token: ContentRunToken) => boolean;
  /** One item is done (stored, failed or skipped): it is no longer on its way. */
  finishItem: (token: ContentRunToken, path: string) => void;
  /** The run ended or was aborted: nothing it left behind is still fetched. */
  end: (token: ContentRunToken) => void;
  /** True while this tab's run will still fetch `path`. */
  isQueued: (username: string, path: string) => boolean;
  /** A copy of the paths the account's run still has queued, keyed by {@link contentRunKey}. */
  snapshot: (username: string) => ReadonlySet<string>;
  /** Called after the queue changes, or after {@link ContentRunQueue.notify}. */
  subscribe: (listener: () => void) => () => void;
  /** Tells the subscribers about a change kept outside the queue (a recorded failure). */
  notify: () => void;
  /** Test hook: forget every run. */
  reset: () => void;
};

/** Leading slashes do not matter: `/users/a/x.md` and `users/a/x.md` are one item. */
export function contentRunKey(path: string): string {
  return path.trim().replace(/^\/+/, "");
}

export function createContentRunQueue(): ContentRunQueue {
  const runs = new Map<string, { id: number; queued: Set<string> }>();
  const listeners = new Set<() => void>();
  let nextRunId = 1;

  const notify = () => {
    for (const listener of listeners) listener();
  };
  const isCurrent = (token: ContentRunToken) => runs.get(token.username)?.id === token.id;

  return {
    begin(username, paths) {
      const id = nextRunId;
      nextRunId += 1;
      runs.set(username, { id, queued: new Set(paths.map(contentRunKey)) });
      notify();
      return { username, id };
    },
    isCurrent,
    finishItem(token, path) {
      const run = runs.get(token.username);
      if (run?.id !== token.id) return;
      if (run.queued.delete(contentRunKey(path))) notify();
    },
    end(token) {
      if (!isCurrent(token)) return;
      runs.delete(token.username);
      notify();
    },
    isQueued(username, path) {
      return runs.get(username)?.queued.has(contentRunKey(path)) ?? false;
    },
    snapshot(username) {
      return new Set(runs.get(username)?.queued);
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    notify,
    reset() {
      runs.clear();
    },
  };
}
