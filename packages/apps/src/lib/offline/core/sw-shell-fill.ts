/**
 * Shell first, the rest in the background (#3275). The service worker installs
 * only the app shell (entries the build flags `shell: true`, see
 * `scripts/sw-shell-entries.ts`). This module covers the other two parts:
 *
 * - **On first use:** a precache URL that is not cached yet (a route chunk the
 *   user opens before the fill reached it) is answered from the network and
 *   stored under its precache key on the way (`answerFromCacheOrNetwork`).
 * - **Background fill:** once the page has been quiet for a while, the worker
 *   fetches every remaining manifest entry at a calm, fixed pace
 *   (`ShellFill`), so every app opens offline after one online visit to any
 *   page (#1628) once the fill reports done.
 *
 * Old entries are removed on activate exactly as before (the precache
 * controller deletes every cached key the new manifest does not list), and a
 * new version repeats the same shell-first install and fill. Unchanged hashed
 * files keep their key, so an update fetches only what changed.
 */

/** One precache manifest entry, resolved against the worker's origin. */
export type ShellFillEntry = {
  /** Absolute URL the network serves. */
  url: string;
  /** Absolute precache key (the URL, plus `__WB_REVISION__` for unhashed files). */
  cacheKey: string;
  revision: string | null;
};

/**
 * The fill's pace. Two lanes, each pausing 10 s after every request, so the
 * fill alone never makes more than 12 requests a minute. The host bans a
 * client above about 60 requests a minute per IP; one idle tab makes about 20
 * (the push stream), and the worker's governor caps all polls at 30 a minute,
 * so polls plus the fill stay at or below 42, with room for the user's own
 * clicks. On top of that the fill yields to the app: it waits until no request
 * of the app's own (navigation, asset, API read or write, first download) has
 * started for `quietMs`, and it holds while the governor's brake is on (a 429,
 * 503 or network failure). Polls do not count as activity, or the fill would
 * never start. About 280 entries at this pace take some 25 quiet minutes.
 */
export const SHELL_FILL_PACE = {
  /** Requests in flight at once. */
  concurrency: 2,
  /** Each lane waits this long after a request before its next one. */
  pauseMs: 10_000,
  /** No request of the app's own for this long counts as quiet. */
  quietMs: 5_000,
  /** A busy page never holds the fill back longer than this per request. */
  maxQuietWaitMs: 30_000,
  /** How often a waiting lane looks again. */
  pollMs: 1_000,
  /**
   * One run stops after this long and the page's next nudge starts another:
   * browsers stop a worker whose event stays open for about 5 minutes.
   */
  sliceMs: 240_000,
} as const;

export type ShellFillPace = { -readonly [K in keyof typeof SHELL_FILL_PACE]: number };

/**
 * The pause a test build asks for (`VITE_WGW_SW_FILL_PAUSE_MS`). Only a whole
 * number below the shipped pause counts: unset, empty or anything else keeps
 * the shipped pace, so a production build can never fill faster by accident.
 */
export function fillPaceOverride(raw: string | undefined): Partial<ShellFillPace> {
  const text = raw?.trim() ?? "";
  if (!/^\d+$/.test(text)) return {};
  const pauseMs = Number(text);
  return pauseMs < SHELL_FILL_PACE.pauseMs ? { pauseMs } : {};
}

/**
 * `waiting`: entries are missing and no run is going (or a run waits for quiet).
 * `filling`: a request is going out. `offline`: the last run stopped because the
 * connection went away; the next nudge resumes it. `superseded`: a newer worker is
 * installing or waiting, so this one stopped. `done`: every entry is cached.
 */
export type ShellFillState = "waiting" | "filling" | "offline" | "superseded" | "done";

export type ShellFillStatus = {
  state: ShellFillState;
  done: boolean;
  /** Manifest entries in the cache. */
  cached: number;
  total: number;
  /** Entries the server refused (4xx) in this worker's lifetime; not retried. */
  missing: number;
  /** Requests the fill has sent in this worker's lifetime. */
  fetched: number;
};

/** What storing one entry came to. `busy` (429 or 5xx) ends the run, to retry later. */
export type FillResult = "stored" | "missing" | "busy";

export type ShellFillDeps = {
  entries: readonly ShellFillEntry[];
  /** The precache keys currently in the cache. */
  cachedKeys: () => Promise<ReadonlySet<string>>;
  /** Fetch one entry and store it; throws when the network is gone. */
  fetchAndStore: (entry: ShellFillEntry) => Promise<FillResult>;
  isOnline: () => boolean;
  /** The governor's shared brake is on. */
  isBraked: () => boolean;
  /**
   * A newer worker is installing or waiting. The fill then stops within a poll:
   * Chrome activates a waiting worker, even one that called `skipWaiting()`,
   * only once the active worker has no open event, and the fill holds one (the
   * nudge's `waitUntil`) for up to a slice. The new worker fills from there.
   */
  superseded?: () => boolean;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  pace?: Partial<ShellFillPace>;
};

/**
 * A response that may be stored under a precache key: a whole same-origin file.
 * A 206 (a `Range` request for the notification sound) is only part of one.
 */
export function isStorableResponse(response: Response): boolean {
  // `default` is a constructed response (tests); a fetch never returns one.
  const sameOrigin = response.type === "basic" || response.type === "default";
  return response.status === 200 && sameOrigin && !response.redirected;
}

/** Classify a fill response: store it, give up on it, or stop for now. */
export function fillResultFor(response: Response): FillResult | "store" {
  if (isStorableResponse(response)) return "store";
  if (response.status === 429 || response.status >= 500 || response.status === 0) return "busy";
  return "missing";
}

type CacheLike = Pick<Cache, "match" | "put">;

/**
 * Fetch one manifest entry the way Workbox's install would (unhashed files
 * bypass the HTTP cache) and store it under its precache key.
 */
export async function fetchAndStoreEntry(
  entry: ShellFillEntry,
  cache: CacheLike,
  fetcher: (request: Request) => Promise<Response>,
): Promise<FillResult> {
  const response = await fetcher(
    new Request(entry.url, {
      credentials: "same-origin",
      cache: entry.revision ? "reload" : "default",
    }),
  );
  const result = fillResultFor(response);
  if (result !== "store") return result;
  await cache.put(entry.cacheKey, response);
  return "stored";
}

/**
 * Answer a precache URL: from the cache when it is there, otherwise from the
 * network, storing a good answer under the precache key on the way. A route
 * chunk opened before the fill reached it therefore works online and is cached
 * from then on. `keep` receives the store promise (an event's `waitUntil`).
 * An unhashed file (a `__WB_REVISION__` key) is fetched past the HTTP cache, as
 * Workbox's install does, so a stale copy is never stored under the new revision.
 */
export async function answerFromCacheOrNetwork(
  request: Request,
  cacheKey: string,
  cache: CacheLike,
  fetcher: (request: Request) => Promise<Response>,
  keep: (work: Promise<unknown>) => void = () => {},
): Promise<Response> {
  const cached = await cache.match(cacheKey);
  if (cached) return cached;
  const revisioned = new URL(cacheKey).searchParams.has("__WB_REVISION__");
  const fresh = revisioned && request.mode !== "navigate";
  const response = await fetcher(fresh ? new Request(request, { cache: "reload" }) : request);
  if (isStorableResponse(response)) {
    keep(cache.put(cacheKey, response.clone()).catch(() => {}));
  }
  return response;
}

class FillStopped extends Error {}

/** The paced background fill. One instance per worker. */
export class ShellFill {
  private readonly pace: ShellFillPace;
  private lastAppRequestAt = Number.NEGATIVE_INFINITY;
  private running: Promise<void> | null = null;
  private state: ShellFillState = "waiting";
  private readonly missing = new Set<string>();
  private fetched = 0;

  constructor(private readonly deps: ShellFillDeps) {
    this.pace = { ...SHELL_FILL_PACE, ...deps.pace };
  }

  /** A request of the app's own went out (not a poll): the page is busy. */
  noteAppRequest(): void {
    this.lastAppRequestAt = this.deps.now();
  }

  /**
   * Start a run, or join the one going. `first` lists URLs the page already
   * loaded: they are stored at once and unpaced (a first visit loaded them
   * before any worker took control, so nothing else would cache them), so the
   * page that started the fill opens offline right away.
   */
  start(first: readonly string[] = []): Promise<void> {
    this.running ??= this.run(first).finally(() => {
      this.running = null;
    });
    return this.running;
  }

  async status(): Promise<ShellFillStatus> {
    const cached = await this.deps.cachedKeys();
    const count = this.deps.entries.filter((entry) => cached.has(entry.cacheKey)).length;
    const total = this.deps.entries.length;
    const done = count === total;
    if (done) this.state = "done";
    return {
      state: this.state,
      done,
      cached: count,
      total,
      missing: this.missing.size,
      fetched: this.fetched,
    };
  }

  private async run(first: readonly string[]): Promise<void> {
    if (this.isSuperseded()) {
      this.state = "superseded";
      return;
    }
    const deadline = this.deps.now() + this.pace.sliceMs;
    const queue = await this.pending(first);
    if (queue.length === 0) {
      await this.status();
      return;
    }
    this.state = "waiting";
    const stop = { reason: null as ShellFillState | null };
    await this.storeLoaded(queue, first, stop);
    if (queue.length === 0 || stop.reason !== null) {
      const status = await this.status();
      if (!status.done) this.state = stop.reason ?? "waiting";
      return;
    }
    const lanes = Array.from({ length: Math.max(1, this.pace.concurrency) }, (_, lane) =>
      this.lane(lane, queue, deadline, stop),
    );
    await Promise.all(lanes);
    const status = await this.status();
    if (!status.done) this.state = stop.reason ?? "waiting";
  }

  /** Store the entries the page loaded, a few at a time and without the pace; they leave `queue`. */
  private async storeLoaded(
    queue: ShellFillEntry[],
    first: readonly string[],
    stop: { reason: ShellFillState | null },
  ): Promise<void> {
    const early = new Set(first);
    const now = queue.filter((entry) => early.has(entry.url));
    if (now.length === 0 || !this.deps.isOnline()) return;
    const batch = 6;
    for (let at = 0; at < now.length && stop.reason === null; at += batch) {
      if (this.isSuperseded()) {
        stop.reason = "superseded";
        return;
      }
      await Promise.all(
        now.slice(at, at + batch).map(async (entry) => {
          this.fetched += 1;
          try {
            const result = await this.deps.fetchAndStore(entry);
            if (result === "busy") return;
            if (result === "missing") this.missing.add(entry.cacheKey);
            queue.splice(queue.indexOf(entry), 1);
          } catch {
            stop.reason ??= "offline";
          }
        }),
      );
    }
  }

  private async pending(first: readonly string[]): Promise<ShellFillEntry[]> {
    const cached = await this.deps.cachedKeys();
    const open = this.deps.entries.filter(
      (entry) => !cached.has(entry.cacheKey) && !this.missing.has(entry.cacheKey),
    );
    const early = new Set(first);
    return [
      ...open.filter((entry) => early.has(entry.url)),
      ...open.filter((entry) => !early.has(entry.url)),
    ];
  }

  private async lane(
    lane: number,
    queue: ShellFillEntry[],
    deadline: number,
    stop: { reason: ShellFillState | null },
  ): Promise<void> {
    // Stagger the lanes, so their requests interleave instead of pairing up.
    try {
      if (lane > 0) await this.pause((this.pace.pauseMs * lane) / this.pace.concurrency, stop);
      while (queue.length > 0 && stop.reason === null) {
        await this.waitForTurn(deadline, stop);
        const entry = queue.shift();
        if (!entry) return;
        this.state = "filling";
        this.fetched += 1;
        let result: FillResult;
        try {
          result = await this.deps.fetchAndStore(entry);
        } catch {
          // A failed fetch means the connection is gone: stop, resume on the next nudge.
          queue.unshift(entry);
          throw new FillStopped("offline");
        }
        if (result === "missing") this.missing.add(entry.cacheKey);
        if (result === "busy") {
          queue.unshift(entry);
          throw new FillStopped("waiting");
        }
        this.state = "waiting";
        await this.pause(this.pace.pauseMs, stop);
      }
    } catch (error) {
      if (!(error instanceof FillStopped)) throw error;
      stop.reason ??= error.message as ShellFillState;
    }
  }

  private isSuperseded(): boolean {
    return this.deps.superseded?.() ?? false;
  }

  /** Sleep `ms` in polls, so a newer worker or another lane's stop ends it early. */
  private async pause(ms: number, stop: { reason: ShellFillState | null }): Promise<void> {
    for (let left = ms; left > 0; left -= this.pace.pollMs) {
      if (stop.reason !== null) throw new FillStopped(stop.reason);
      if (this.isSuperseded()) throw new FillStopped("superseded");
      await this.deps.sleep(Math.min(left, this.pace.pollMs));
    }
  }

  /** Wait until the page is quiet and the brake is off; stop when offline or out of time. */
  private async waitForTurn(
    deadline: number,
    stop: { reason: ShellFillState | null },
  ): Promise<void> {
    const started = this.deps.now();
    for (;;) {
      if (stop.reason !== null) throw new FillStopped(stop.reason);
      if (this.isSuperseded()) throw new FillStopped("superseded");
      if (!this.deps.isOnline()) throw new FillStopped("offline");
      const now = this.deps.now();
      if (now >= deadline) throw new FillStopped("waiting");
      const quiet = now - this.lastAppRequestAt >= this.pace.quietMs;
      const waitedEnough = now - started >= this.pace.maxQuietWaitMs;
      if (!this.deps.isBraked() && (quiet || waitedEnough)) return;
      await this.deps.sleep(this.pace.pollMs);
    }
  }
}
