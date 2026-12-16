import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { JmapMethodError } from "../core/errors.js";
import type { JmapClient } from "../core/JmapClient.js";
import {
  JmapInboundAdapter,
  MAX_REWOUND_ROUNDS,
  SHARED_ROUND_WAIT_MS,
  WIPE_RESYNC_RETRY_MS,
} from "./JmapInboundAdapter";
import { FakeSyncBrowser, type FakeSyncTab } from "./mock/fake-sync-tabs";

/** The server's Note state; a remote change moves it on. */
const server = { state: "n1" };

/** One tab's adapter: a pull reads the changes since its cursor and stores the server's state. */
class TabAdapter extends JmapInboundAdapter {
  #states = new Map<string, string>([["Note", "n1"]]);
  /** The cursor each pull started from. */
  pulledFrom: string[] = [];
  /** The cache write the next pull starts and does not wait for. */
  nextWrite: Promise<unknown> | undefined;
  /** True while the server has pruned its change log: a pull then fails. */
  changeLogExpired = false;
  /** True: a pull stores the new state, then throws (a `Note/get` that fails after `Note/changes`). */
  throwAfterStore = false;
  /** True: a pull throws before it stores a state (a network failure). */
  throwBeforeStore = false;
  relists = 0;
  repaints = 0;
  protected readonly pushTypes = ["Note"];
  protected get jmapClient(): JmapClient {
    return {
      getState: (_account: string, type: string) => this.#states.get(type),
      setState: (_account: string, type: string, state: string) => this.#states.set(type, state),
    } as unknown as JmapClient;
  }
  get accountId(): string {
    return "alice";
  }
  get cursor(): string | undefined {
    return this.#states.get("Note");
  }
  protected async pullChanges(): Promise<void> {
    this.pulledFrom.push(this.cursor ?? "");
    if (this.changeLogExpired) {
      throw new JmapMethodError("Note/changes", "c0", { type: "cannotCalculateChanges" });
    }
    if (this.throwBeforeStore) throw new Error("network down");
    this.#states.set("Note", server.state);
    if (this.throwAfterStore) throw new Error("Note/get failed");
    if (this.nextWrite) this.ingesting(this.nextWrite);
    this.nextWrite = undefined;
  }
  /** The full re-list writes everything to the shared cache and stores the server's state. */
  protected async refetchAll(): Promise<void> {
    this.relists += 1;
    this.#states.set("Note", server.state);
    if (this.nextWrite) this.ingesting(this.nextWrite);
    this.nextWrite = undefined;
  }
  protected reportSyncError(): void {}
}

const settle = async () => {
  for (let i = 0; i < 8; i++) await vi.advanceTimersByTimeAsync(1);
};

function open(tab: FakeSyncTab) {
  const adapter = new TabAdapter();
  const close = adapter.shareAcrossTabs(tab.share, () => {
    adapter.repaints += 1;
  });
  return { adapter, close };
}

describe("JmapInboundAdapter shared across tabs (#2252)", () => {
  let browser: FakeSyncBrowser;

  beforeEach(() => {
    vi.useFakeTimers();
    server.state = "n1";
    browser = new FakeSyncBrowser();
  });
  afterEach(() => vi.useRealTimers());

  /** Two tabs; the first owns the sync and has made its catch-up round. */
  async function twoTabs() {
    const tabA = browser.tab("a");
    const a = open(tabA);
    await settle();
    const tabB = browser.tab("b");
    const b = open(tabB);
    await settle();
    a.adapter.pulledFrom.length = 0;
    return { tabA, tabB, a, b };
  }

  it("a tab that opens later runs no push round and no poll; the first tab does", async () => {
    const { a, b } = await twoTabs();
    a.adapter.startPolling(1000);
    b.adapter.startPolling(1000);

    // The push reaches both tabs; the later tab confirms on the first tab's round.
    server.state = "n2";
    const inB = b.adapter.syncIfStale({ Note: "n2" });
    const inA = a.adapter.syncIfStale({ Note: "n2" });
    await settle();
    await expect(inA).resolves.toBe(true);
    await expect(inB).resolves.toBe(true);
    expect(a.adapter.pulledFrom).toEqual(["n1"]);
    expect(b.adapter.pulledFrom).toEqual([]);
    expect(b.adapter.cursor).toBe("n2");
    expect(b.adapter.repaints).toBe(1);

    await vi.advanceTimersByTimeAsync(3000);
    expect(a.adapter.pulledFrom).toHaveLength(4);
    expect(b.adapter.pulledFrom).toEqual([]);
    a.adapter.stopPolling();
    b.adapter.stopPolling();
  });

  it("a push the tab is not behind on is confirmed at once, without a round", async () => {
    const { b } = await twoTabs();
    await expect(b.adapter.syncIfStale({ Note: "n1" })).resolves.toBe(true);
    expect(b.adapter.pulledFrom).toEqual([]);
  });

  // The syncing tab loaded after the change: it has nothing to pull and stays silent.
  it("a tab behind on a push pulls for itself when the syncing tab tells it nothing", async () => {
    const { a, b } = await twoTabs();
    server.state = "n2";
    const inB = b.adapter.syncIfStale({ Note: "n2" });

    await vi.advanceTimersByTimeAsync(SHARED_ROUND_WAIT_MS - 1);
    expect(b.adapter.pulledFrom).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);

    await expect(inB).resolves.toBe(true);
    expect(b.adapter.pulledFrom).toEqual(["n1"]);
    expect(a.adapter.pulledFrom).toEqual([]);
  });

  // A push held for 5 s would hold up every push after it (the hub runs one at a time).
  it("a push that waits when the tab takes over the sync pulls at once", async () => {
    const { a, b } = await twoTabs();
    server.state = "n2";
    const inB = b.adapter.syncIfStale({ Note: "n2" });

    a.close();
    await settle();

    await expect(inB).resolves.toBe(true);
    expect(b.adapter.cursor).toBe("n2");
  });

  it("a push that arrives before the first tab holds the lock does not wait", async () => {
    const adapter = new TabAdapter();
    const close = adapter.shareAcrossTabs(browser.tab("a").share, () => undefined);
    server.state = "n2";
    const pushed = adapter.syncIfStale({ Note: "n2" });

    await settle();

    await expect(pushed).resolves.toBe(true);
    expect(adapter.cursor).toBe("n2");
    close();
  });

  it("the syncing tab tells the others about a push round that found nothing", async () => {
    const { a, b } = await twoTabs();
    // A push for a state the round is already past: b is behind on it, a pulls nothing new.
    const inB = b.adapter.syncIfStale({ Note: "n0" });
    await a.adapter.syncIfStale({ Note: "n0" });
    await settle();

    await expect(inB).resolves.toBe(true);
    expect(b.adapter.pulledFrom).toEqual([]);
  });

  it("an explicit sync runs in any tab", async () => {
    const { b } = await twoTabs();
    await b.adapter.sync();
    expect(b.adapter.pulledFrom).toEqual(["n1"]);
  });

  it("the other tab gets the cursor and repaints once the round's writes are in the cache", async () => {
    const { a, b } = await twoTabs();
    let written!: () => void;
    a.adapter.nextWrite = new Promise<void>((resolve) => (written = resolve));

    server.state = "n2";
    const round = a.adapter.sync();
    await settle();
    expect(b.adapter.repaints).toBe(0);
    expect(b.adapter.cursor).toBe("n1");

    written();
    await round;
    await settle();
    expect(b.adapter.repaints).toBe(1);
    expect(b.adapter.cursor).toBe("n2");
  });

  it("a round that found nothing tells the other tabs nothing", async () => {
    const { a, b } = await twoTabs();
    await a.adapter.sync();
    await a.adapter.sync();
    await settle();
    expect(b.adapter.repaints).toBe(0);
  });

  it("owner closes: the next tab catches up from the shared cursor", async () => {
    const { a, b } = await twoTabs();
    server.state = "n2";
    await a.adapter.sync();
    await settle();

    server.state = "n3";
    a.close();
    await settle();

    expect(b.adapter.pulledFrom).toEqual(["n2"]);
    expect(b.adapter.cursor).toBe("n3");
    // It owns the sync now: a push round runs here.
    server.state = "n4";
    await b.adapter.syncIfStale({ Note: "n4" });
    expect(b.adapter.pulledFrom).toEqual(["n2", "n3"]);
  });

  it("owner closes before its write landed: the next tab reads that change again", async () => {
    const { a, b } = await twoTabs();
    a.adapter.nextWrite = new Promise<void>(() => undefined);
    server.state = "n2";
    void a.adapter.sync();
    await settle();

    a.close();
    await settle();

    // Not from n2: nothing says the change a's cursor covers is in the cache.
    expect(b.adapter.pulledFrom).toEqual(["n1"]);
  });

  it("a failed cache write rewinds the cursor and shares nothing; the next round and the other tab read it again", async () => {
    const { a, b } = await twoTabs();
    a.adapter.nextWrite = Promise.reject(new Error("quota"));
    server.state = "n2";
    expect(await a.adapter.syncIfStale({ Note: "n2" })).toBe(false);
    await settle();
    expect(a.adapter.cursor).toBe("n1");
    expect(b.adapter.cursor).toBe("n1");
    expect(b.adapter.repaints).toBe(0);

    await a.adapter.sync();
    await settle();
    expect(a.adapter.pulledFrom).toEqual(["n1", "n1"]);
    expect(a.adapter.cursor).toBe("n2");
    expect(b.adapter.cursor).toBe("n2");
    expect(b.adapter.repaints).toBe(1);
  });

  it("a pull that throws after storing its state rewinds the cursor; the next sync pulls from it", async () => {
    const { a, b } = await twoTabs();
    server.state = "n2";
    a.adapter.throwAfterStore = true;
    expect(await a.adapter.syncIfStale({ Note: "n2" })).toBe(false);
    await settle();
    expect(a.adapter.cursor).toBe("n1");
    expect(b.adapter.cursor).toBe("n1");
    expect(b.adapter.repaints).toBe(0);

    a.adapter.throwAfterStore = false;
    await a.adapter.sync();
    await settle();
    expect(a.adapter.pulledFrom).toEqual(["n1", "n1"]);
    expect(a.adapter.cursor).toBe("n2");
  });

  it("rounds that fail before storing a state do not use up the rewind budget", async () => {
    const { a } = await twoTabs();
    server.state = "n2";
    a.adapter.throwBeforeStore = true;
    for (let round = 0; round < MAX_REWOUND_ROUNDS; round += 1) {
      expect(await a.adapter.syncIfStale({ Note: "n2" })).toBe(false);
    }
    a.adapter.throwBeforeStore = false;
    a.adapter.throwAfterStore = true;
    expect(await a.adapter.syncIfStale({ Note: "n2" })).toBe(false);
    expect(a.adapter.cursor).toBe("n1");

    a.adapter.throwAfterStore = false;
    await a.adapter.sync();
    await settle();
    expect(a.adapter.pulledFrom.at(-1)).toBe("n1");
    expect(a.adapter.cursor).toBe("n2");
  });

  it("store-then-throw rounds stop rewinding after the cap", async () => {
    const { a } = await twoTabs();
    server.state = "n2";
    a.adapter.throwAfterStore = true;
    for (let round = 0; round < MAX_REWOUND_ROUNDS; round += 1) {
      expect(await a.adapter.syncIfStale({ Note: "n2" })).toBe(false);
      expect(a.adapter.cursor).toBe("n1");
    }
    expect(await a.adapter.syncIfStale({ Note: "n2" })).toBe(false);
    expect(a.adapter.cursor).toBe("n2");
  });

  // A record that can never be written must not be pulled again without end.
  it("a cache write that keeps failing stops rewinding after a few rounds", async () => {
    const { a, b } = await twoTabs();
    server.state = "n2";
    for (let round = 0; round < MAX_REWOUND_ROUNDS; round += 1) {
      a.adapter.nextWrite = Promise.reject(new Error("quota"));
      expect(await a.adapter.syncIfStale({ Note: "n2" })).toBe(false);
      expect(a.adapter.cursor).toBe("n1");
    }

    a.adapter.nextWrite = Promise.reject(new Error("quota"));
    expect(await a.adapter.syncIfStale({ Note: "n2" })).toBe(true);
    await settle();

    expect(a.adapter.cursor).toBe("n2");
    expect(b.adapter.cursor).toBe("n2");
    // The next failure starts a new count.
    server.state = "n3";
    a.adapter.nextWrite = Promise.reject(new Error("quota"));
    expect(await a.adapter.syncIfStale({ Note: "n3" })).toBe(false);
    expect(a.adapter.cursor).toBe("n2");
  });

  it("owner hidden while push is down: the visible tab takes over and its poll runs", async () => {
    const { tabA, a, b } = await twoTabs();
    a.adapter.startPolling(1000);
    b.adapter.startPolling(1000);
    server.state = "n2";

    tabA.setVisible(false);
    await settle();
    expect(browser.owner()).toBe("b");
    // The catch-up round on takeover, then the poll: no push needed.
    expect(b.adapter.pulledFrom).toEqual(["n1"]);
    a.adapter.pulledFrom.length = 0;
    server.state = "n3";
    await vi.advanceTimersByTimeAsync(1000);
    expect(b.adapter.pulledFrom).toEqual(["n1", "n2"]);
    expect(a.adapter.pulledFrom).toEqual([]);
    // The hidden tab reads what the visible tab wrote.
    await settle();
    expect(a.adapter.cursor).toBe("n3");
    expect(a.adapter.repaints).toBeGreaterThan(0);
    a.adapter.stopPolling();
    b.adapter.stopPolling();
  });

  // Every tab's re-list covers the same records (Calendar: the same bootstrap
  // window), so one re-list into the shared cache serves every tab.
  it("after an expired change log the syncing tab re-lists once; the other tab repaints from the cache", async () => {
    const { a, b } = await twoTabs();
    let written!: () => void;
    a.adapter.changeLogExpired = true;
    a.adapter.nextWrite = new Promise<void>((resolve) => (written = resolve));
    server.state = "n9";

    const inB = b.adapter.syncIfStale({ Note: "n9" });
    const inA = a.adapter.syncIfStale({ Note: "n9" });
    await settle();
    // Not before the re-listed records are in the cache.
    expect(b.adapter.repaints).toBe(0);

    written();
    await settle();
    await expect(inA).resolves.toBe(true);
    await expect(inB).resolves.toBe(true);
    expect(a.adapter.relists).toBe(1);
    expect(b.adapter.repaints).toBe(1);
    expect(b.adapter.relists).toBe(0);
    expect(b.adapter.pulledFrom).toEqual([]);
    // The other tab continues from the re-list, not from its expired cursor.
    expect(b.adapter.cursor).toBe("n9");
  });

  it("a tab that stops sharing syncs for itself again", async () => {
    const { b } = await twoTabs();
    b.close();
    server.state = "n2";
    await expect(b.adapter.syncIfStale({ Note: "n2" })).resolves.toBe(true);
    expect(b.adapter.pulledFrom).toEqual(["n1"]);
  });

  describe("wipe mark", () => {
    function markGate(initial: string | null) {
      const gate = {
        mark: initial,
        pending: async () => gate.mark,
        clear: async (token: string) => {
          if (gate.mark === token) gate.mark = null;
        },
      };
      return gate;
    }

    it("a wipe re-list asked for before the tab owns the seat runs when it becomes owner", async () => {
      const adapter = new TabAdapter();
      const gate = markGate("w1");
      adapter.setWipeResyncGate(gate);
      const tab = browser.tab("solo");
      const close = adapter.shareAcrossTabs(tab.share, () => {});
      // Asked for in the same tick the seat is requested: the lock has not resolved yet.
      const asked = adapter.resyncAfterCacheWipe();

      await settle();

      await expect(asked).resolves.toBe(false);

      expect(adapter.relists).toBe(1);
      expect(gate.mark).toBeNull();
      close();
    });

    it("a push whose states match still runs a round while the mark is set", async () => {
      const adapter = new TabAdapter();
      const gate = markGate("w1");
      adapter.setWipeResyncGate(gate);

      await expect(adapter.syncIfStale({ Note: "n1" })).resolves.toBe(true);

      expect(adapter.relists).toBe(1);
      expect(gate.mark).toBeNull();
    });

    it("a mark that cannot be read fails the round instead of pulling changes", async () => {
      const adapter = new TabAdapter();
      adapter.setWipeResyncGate({
        pending: async () => {
          throw new Error("idb closed");
        },
        clear: async () => {},
      });

      await adapter.sync();

      expect(adapter.pulledFrom).toEqual([]);
      expect(adapter.relists).toBe(0);
    });

    it("lists again later after a failed re-list, with no push and no sync() call", async () => {
      const adapter = new TabAdapter();
      const gate = markGate("w1");
      adapter.setWipeResyncGate(gate);
      let failing = true;
      const refetch = Reflect.get(adapter, "refetchAll") as () => Promise<void>;
      Reflect.set(adapter, "refetchAll", async () => {
        if (failing) throw new Error("503");
        await refetch.call(adapter);
      });

      await expect(adapter.resyncAfterCacheWipe()).resolves.toBe(false);
      expect(gate.mark).toBe("w1");
      failing = false;
      await vi.advanceTimersByTimeAsync(WIPE_RESYNC_RETRY_MS + 1);

      expect(adapter.relists).toBe(1);
      expect(gate.mark).toBeNull();
    });

    it("keeps the mark when the snapshot write failed past the rewind cap", async () => {
      const adapter = new TabAdapter();
      const gate = markGate("w1");
      adapter.setWipeResyncGate(gate);
      for (let round = 0; round <= MAX_REWOUND_ROUNDS; round++) {
        adapter.nextWrite = Promise.reject(new Error("quota"));
        // The cursor moves each round, so the rewind counter grows up to the cap.
        server.state = `n${round + 2}`;
        await adapter.sync();
      }

      expect(gate.mark).toBe("w1");
      adapter.setWipeResyncGate(null);
    });

    it("a wipe re-list that does not move the cursor is published to the other tab", async () => {
      const adapter = new TabAdapter();
      adapter.setWipeResyncGate(markGate("w1"));
      const close = adapter.shareAcrossTabs(browser.tab("solo").share, () => {});
      const asked = adapter.resyncAfterCacheWipe();
      const other = open(browser.tab("other"));

      await settle();
      await asked;

      expect(adapter.relists).toBe(1);
      expect(other.adapter.repaints).toBe(1);
      expect(other.adapter.relists).toBe(0);
      close();
      other.close();
    });

    it("a retried wipe re-list is published to the other tab without another sync() call", async () => {
      const { a, b } = await twoTabs();
      const gate = markGate("w1");
      a.adapter.setWipeResyncGate(gate);
      let failing = true;
      const refetch = Reflect.get(a.adapter, "refetchAll") as () => Promise<void>;
      Reflect.set(a.adapter, "refetchAll", async () => {
        if (failing) throw new Error("503");
        await refetch.call(a.adapter);
      });

      await expect(a.adapter.resyncAfterCacheWipe()).resolves.toBe(false);
      failing = false;
      await vi.advanceTimersByTimeAsync(WIPE_RESYNC_RETRY_MS + 1);
      await settle();

      expect(gate.mark).toBeNull();
      expect(b.adapter.repaints).toBe(1);
      expect(b.adapter.relists).toBe(0);
      a.adapter.setWipeResyncGate(null);
    });
  });
});
