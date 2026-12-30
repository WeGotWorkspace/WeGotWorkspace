import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  answerFromCacheOrNetwork,
  fetchAndStoreEntry,
  fillPaceOverride,
  fillResultFor,
  isStorableResponse,
  SHELL_FILL_PACE,
  ShellFill,
  type FillResult,
  type ShellFillEntry,
} from "./sw-shell-fill";

const ORIGIN = "https://suite.test";

function entry(path: string, revision: string | null = null): ShellFillEntry {
  const url = `${ORIGIN}/${path}`;
  return { url, cacheKey: revision ? `${url}?__WB_REVISION__=${revision}` : url, revision };
}

const ENTRIES = Array.from({ length: 30 }, (_, index) => entry(`assets/chunk-${index}.js`));

type HarnessOptions = {
  entries?: ShellFillEntry[];
  cached?: string[];
  result?: (entry: ShellFillEntry) => FillResult | "throw";
  online?: () => boolean;
  braked?: () => boolean;
  superseded?: () => boolean;
};

function harness(options: HarnessOptions = {}) {
  const entries = options.entries ?? ENTRIES;
  const cache = new Set(options.cached ?? []);
  const sentAt: number[] = [];
  const sent: string[] = [];
  const fill = new ShellFill({
    entries,
    cachedKeys: async () => new Set(cache),
    fetchAndStore: async (next) => {
      sentAt.push(Date.now());
      sent.push(next.url);
      const result = options.result?.(next) ?? "stored";
      if (result === "throw") throw new TypeError("Failed to fetch");
      if (result === "stored") cache.add(next.cacheKey);
      return result;
    },
    isOnline: options.online ?? (() => true),
    isBraked: options.braked ?? (() => false),
    superseded: options.superseded,
    now: () => Date.now(),
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  });
  return { fill, cache, sent, sentAt };
}

/** Most requests started in any window of `windowMs`. */
function peakPerWindow(times: number[], windowMs = 60_000): number {
  let peak = 0;
  for (const start of times) {
    peak = Math.max(peak, times.filter((t) => t >= start && t < start + windowMs).length);
  }
  return peak;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(0);
});

afterEach(() => {
  vi.useRealTimers();
});

async function runUntilSettled(
  promise: Promise<void>,
  ms: number = SHELL_FILL_PACE.sliceMs,
): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms);
  await promise;
}

describe("ShellFill pace", () => {
  it("fetches every missing entry, then reports done", async () => {
    const { fill, sent } = harness();
    await runUntilSettled(fill.start());
    expect(sent).toHaveLength(ENTRIES.length);
    expect(await fill.status()).toMatchObject({
      state: "done",
      done: true,
      cached: ENTRIES.length,
      total: ENTRIES.length,
      fetched: ENTRIES.length,
    });
  });

  it("never sends more than 12 requests a minute, two at a time at most", async () => {
    const { fill, sentAt } = harness();
    await runUntilSettled(fill.start());
    expect(peakPerWindow(sentAt)).toBeLessThanOrEqual(12);
    expect(peakPerWindow(sentAt, 1)).toBeLessThanOrEqual(1);
  });

  it("waits until the app's own requests have been quiet", async () => {
    const { fill, sent } = harness();
    const run = fill.start();
    // The app keeps loading for 20 s: a request every 2 s.
    for (let t = 0; t < 20_000; t += 2_000) {
      fill.noteAppRequest();
      await vi.advanceTimersByTimeAsync(2_000);
    }
    expect(sent).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(SHELL_FILL_PACE.quietMs + SHELL_FILL_PACE.pollMs);
    expect(sent.length).toBeGreaterThan(0);
    await runUntilSettled(run);
  });

  it("is not held back for ever by a page that never goes quiet", async () => {
    const { fill, sent } = harness();
    const run = fill.start();
    for (let t = 0; t <= SHELL_FILL_PACE.maxQuietWaitMs + 2_000; t += 1_000) {
      fill.noteAppRequest();
      await vi.advanceTimersByTimeAsync(1_000);
    }
    expect(sent.length).toBeGreaterThan(0);
    await runUntilSettled(run);
  });

  it("holds while the governor's brake is on", async () => {
    let braked = true;
    const { fill, sent } = harness({ braked: () => braked });
    const run = fill.start();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(sent).toHaveLength(0);
    braked = false;
    await runUntilSettled(run);
    expect(sent.length).toBeGreaterThan(0);
  });

  it("stops after one slice; the next start carries on", async () => {
    const entries = Array.from({ length: 80 }, (_, index) => entry(`assets/c-${index}.js`));
    const { fill, sent } = harness({ entries });
    await runUntilSettled(fill.start(), SHELL_FILL_PACE.sliceMs + 60_000);
    const firstSlice = sent.length;
    expect(firstSlice).toBeGreaterThan(0);
    expect(firstSlice).toBeLessThan(entries.length);
    expect((await fill.status()).state).toBe("waiting");
    await runUntilSettled(fill.start(), SHELL_FILL_PACE.sliceMs + 60_000);
    expect(sent.length).toBeGreaterThan(firstSlice);
    expect(new Set(sent).size).toBe(sent.length);
  });
});

describe("ShellFill order and state", () => {
  it("skips cached entries and fetches what the page loaded first", async () => {
    const { fill, sent } = harness({
      cached: [ENTRIES[0].cacheKey, ENTRIES[1].cacheKey],
    });
    await runUntilSettled(fill.start([ENTRIES[20].url, ENTRIES[1].url]));
    expect(sent[0]).toBe(ENTRIES[20].url);
    expect(sent).not.toContain(ENTRIES[0].url);
    expect(sent).not.toContain(ENTRIES[1].url);
    expect(sent).toHaveLength(ENTRIES.length - 2);
  });

  it("stores what the page loaded at once, without the quiet wait or the pace", async () => {
    const { fill, sent } = harness();
    fill.noteAppRequest();
    const run = fill.start([ENTRIES[20].url, ENTRIES[1].url]);
    await vi.advanceTimersByTimeAsync(0);
    expect(sent).toEqual(expect.arrayContaining([ENTRIES[20].url, ENTRIES[1].url]));
    expect(sent).toHaveLength(2);
    await runUntilSettled(run);
    expect(new Set(sent).size).toBe(sent.length);
  });

  it("joins the run that is going instead of starting a second one", async () => {
    const { fill } = harness();
    const first = fill.start();
    expect(fill.start()).toBe(first);
    await runUntilSettled(first);
  });

  it("is done at once when everything is cached", async () => {
    const { fill, sent } = harness({ cached: ENTRIES.map((e) => e.cacheKey) });
    await fill.start();
    expect(sent).toHaveLength(0);
    expect((await fill.status()).done).toBe(true);
  });

  it("stops when the connection goes away and resumes on the next start", async () => {
    let online = true;
    const { fill, sent } = harness({
      online: () => online,
      result: () => (online ? "stored" : "throw"),
    });
    const run = fill.start();
    await vi.advanceTimersByTimeAsync(30_000);
    online = false;
    await runUntilSettled(run);
    const before = sent.length;
    expect(before).toBeLessThan(ENTRIES.length);
    expect((await fill.status()).state).toBe("offline");
    online = true;
    await runUntilSettled(fill.start());
    expect((await fill.status()).done).toBe(true);
  });

  it("stops on a failed fetch and retries that entry next time", async () => {
    let failing = true;
    const { fill, sent } = harness({
      result: (next) => (failing && next === ENTRIES[3] ? "throw" : "stored"),
    });
    await runUntilSettled(fill.start());
    expect((await fill.status()).state).toBe("offline");
    failing = false;
    await runUntilSettled(fill.start());
    expect(sent.filter((url) => url === ENTRIES[3].url)).toHaveLength(2);
    expect((await fill.status()).done).toBe(true);
  });

  it("backs off on a busy server and never retries a missing file in this worker", async () => {
    let busy = true;
    const { fill, sent } = harness({
      result: (next) =>
        next === ENTRIES[2] ? "missing" : busy && next === ENTRIES[5] ? "busy" : "stored",
    });
    await runUntilSettled(fill.start());
    expect((await fill.status()).state).toBe("waiting");
    busy = false;
    await runUntilSettled(fill.start());
    const status = await fill.status();
    expect(status).toMatchObject({ done: false, missing: 1, cached: ENTRIES.length - 1 });
    expect(sent.filter((url) => url === ENTRIES[2].url)).toHaveLength(1);
  });

  it("ends its run within a poll once a newer worker is installing or waiting", async () => {
    // Chrome activates the new worker only once this one has no open event (#3275).
    let newer = false;
    const { fill, sent } = harness({ superseded: () => newer });
    let ended = false;
    const run = fill.start().then(() => {
      ended = true;
    });
    // Mid-run: requests have gone out and both lanes sit in their pause.
    await vi.advanceTimersByTimeAsync(SHELL_FILL_PACE.quietMs + SHELL_FILL_PACE.pauseMs * 2);
    const before = sent.length;
    expect(before).toBeGreaterThan(0);
    newer = true;
    await vi.advanceTimersByTimeAsync(SHELL_FILL_PACE.pollMs);
    expect(ended).toBe(true);
    await run;
    expect(sent).toHaveLength(before);
    expect((await fill.status()).state).toBe("superseded");
  });

  it("stops waiting for a quiet page once a newer worker is there", async () => {
    let newer = false;
    const { fill, sent } = harness({ superseded: () => newer });
    let ended = false;
    const run = fill.start().then(() => {
      ended = true;
    });
    fill.noteAppRequest();
    await vi.advanceTimersByTimeAsync(SHELL_FILL_PACE.pollMs);
    newer = true;
    await vi.advanceTimersByTimeAsync(SHELL_FILL_PACE.pollMs);
    expect(ended).toBe(true);
    await run;
    expect(sent).toHaveLength(0);
  });

  it("does not start while a newer worker is installing or waiting", async () => {
    const { fill, sent } = harness({ superseded: () => true });
    await fill.start([ENTRIES[0].url]);
    expect(sent).toHaveLength(0);
    expect((await fill.status()).state).toBe("superseded");
  });

  it("does not start offline", async () => {
    const { fill, sent } = harness({ online: () => false });
    await runUntilSettled(fill.start());
    expect(sent).toHaveLength(0);
    expect((await fill.status()).state).toBe("offline");
  });
});

describe("fillPaceOverride", () => {
  it("keeps the shipped pace unless a test build asks for a shorter pause", () => {
    expect(fillPaceOverride(undefined)).toEqual({});
    expect(fillPaceOverride("")).toEqual({});
    expect(fillPaceOverride(" ")).toEqual({});
    expect(fillPaceOverride("fast")).toEqual({});
    expect(fillPaceOverride("-1")).toEqual({});
    expect(fillPaceOverride("1.5")).toEqual({});
    expect(fillPaceOverride("60000")).toEqual({});
    expect(fillPaceOverride("200")).toEqual({ pauseMs: 200 });
    expect(fillPaceOverride("0")).toEqual({ pauseMs: 0 });
  });
});

describe("responses", () => {
  const redirected = (response: Response) => {
    Object.defineProperty(response, "redirected", { value: true });
    return response;
  };

  it("stores only good same-origin answers", () => {
    expect(isStorableResponse(new Response("x"))).toBe(true);
    expect(isStorableResponse(new Response("x", { status: 404 }))).toBe(false);
    expect(isStorableResponse(new Response("x", { status: 206 }))).toBe(false);
    expect(isStorableResponse(redirected(new Response("x")))).toBe(false);
    expect(isStorableResponse(Response.error())).toBe(false);
  });

  it("classifies a fill answer", () => {
    expect(fillResultFor(new Response("x"))).toBe("store");
    expect(fillResultFor(new Response("x", { status: 404 }))).toBe("missing");
    expect(fillResultFor(new Response("x", { status: 206 }))).toBe("missing");
    expect(fillResultFor(new Response("x", { status: 429 }))).toBe("busy");
    expect(fillResultFor(new Response("x", { status: 503 }))).toBe("busy");
    expect(fillResultFor(Response.error())).toBe("busy");
  });
});

function fakeCache() {
  const store = new Map<string, Response>();
  return {
    store,
    match: vi.fn(async (key: RequestInfo | URL) => store.get(String(key))?.clone()),
    put: vi.fn(async (key: RequestInfo | URL, response: Response) => {
      store.set(String(key), response);
    }),
  };
}

describe("fetchAndStoreEntry", () => {
  it("stores a hashed file under its URL with the HTTP cache allowed", async () => {
    const cache = fakeCache();
    const fetcher = vi.fn(async (_request: Request) => new Response("code"));
    const hashed = entry("assets/a-1.js");
    expect(await fetchAndStoreEntry(hashed, cache as never, fetcher)).toBe("stored");
    expect(fetcher.mock.calls[0][0].cache).toBe("default");
    expect(await cache.store.get(hashed.cacheKey)?.text()).toBe("code");
  });

  it("bypasses the HTTP cache for a revisioned file and stores it under its key", async () => {
    const cache = fakeCache();
    const fetcher = vi.fn(async (_request: Request) => new Response("<svg/>"));
    const icon = entry("app-icons/home.svg", "abc");
    expect(await fetchAndStoreEntry(icon, cache as never, fetcher)).toBe("stored");
    expect(fetcher.mock.calls[0][0].url).toBe(icon.url);
    expect(fetcher.mock.calls[0][0].cache).toBe("reload");
    expect(cache.store.has(icon.cacheKey)).toBe(true);
  });

  it("stores nothing for a refused file", async () => {
    const cache = fakeCache();
    const result = await fetchAndStoreEntry(entry("x.js"), cache as never, async () => {
      return new Response("", { status: 404 });
    });
    expect(result).toBe("missing");
    expect(cache.put).not.toHaveBeenCalled();
  });
});

describe("answerFromCacheOrNetwork", () => {
  const key = `${ORIGIN}/assets/route-1.js`;

  it("answers from the cache when the file is there", async () => {
    const cache = fakeCache();
    cache.store.set(key, new Response("cached"));
    const fetcher = vi.fn();
    const response = await answerFromCacheOrNetwork(new Request(key), key, cache as never, fetcher);
    expect(await response.text()).toBe("cached");
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("goes to the network on first use and caches the answer on the way", async () => {
    const cache = fakeCache();
    const kept: Promise<unknown>[] = [];
    const response = await answerFromCacheOrNetwork(
      new Request(key),
      key,
      cache as never,
      async () => new Response("fresh"),
      (work) => kept.push(work),
    );
    expect(await response.text()).toBe("fresh");
    await Promise.all(kept);
    expect(await cache.store.get(key)?.text()).toBe("fresh");
  });

  it("fetches a revisioned file past the HTTP cache, a hashed one as the page asked", async () => {
    const icon = `${ORIGIN}/pwa-icons/home-512.png`;
    const seen: RequestCache[] = [];
    const fetcher = async (request: Request) => {
      seen.push(request.cache);
      return new Response("fresh");
    };
    await answerFromCacheOrNetwork(
      new Request(icon),
      `${icon}?__WB_REVISION__=r1`,
      fakeCache() as never,
      fetcher,
    );
    await answerFromCacheOrNetwork(new Request(key), key, fakeCache() as never, fetcher);
    expect(seen).toEqual(["reload", "default"]);
  });

  it("passes a failed answer through without caching it", async () => {
    const cache = fakeCache();
    const response = await answerFromCacheOrNetwork(
      new Request(key),
      key,
      cache as never,
      async () => new Response("", { status: 500 }),
    );
    expect(response.status).toBe(500);
    expect(cache.put).not.toHaveBeenCalled();
  });
});
