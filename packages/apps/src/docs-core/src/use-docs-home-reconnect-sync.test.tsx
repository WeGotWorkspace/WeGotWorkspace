import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ConnectivitySyncRunner } from "@/lib/offline/core/connectivity-sync-runner";
import { useDocsHomeReconnectSync } from "./use-docs-home-reconnect-sync";

type Tally = { flushed: number; failed: number };

/** What each next flush run of a queue reports; an empty queue reports nothing sent. */
const queues = vi.hoisted(() => ({
  docs: [] as Tally[],
  drive: [] as Tally[],
}));
const runners = vi.hoisted(() => ({
  docs: undefined as ConnectivitySyncRunner<Tally> | undefined,
  drive: undefined as ConnectivitySyncRunner<Tally> | undefined,
}));
const hooks = vi.hoisted(() => ({
  reconnect: [] as Array<() => void>,
  flush: undefined as (() => Promise<void>) | undefined,
}));

vi.mock("@/lib/offline/docs/docs-sync-runner", () => ({
  getDocsSyncRunner: () => runners.docs,
}));
vi.mock("@/lib/offline/drive/drive-hybrid-operations", () => ({
  getDriveSyncRunner: () => runners.drive,
}));
vi.mock("@/hooks/use-connectivity", () => ({
  useOnReconnect: (callback: () => void) => {
    hooks.reconnect.push(callback);
  },
}));
vi.mock("@/hooks/use-offline-reconnect-flush", () => ({
  useOfflineReconnectFlush: ({ flush }: { flush: () => Promise<void> }) => {
    hooks.flush = flush;
    return false;
  },
}));

const empty: Tally = { flushed: 0, failed: 0 };

function reconnect(): void {
  // The latest render's callback; every render registers the same reset.
  hooks.reconnect.at(-1)?.();
}

describe("useDocsHomeReconnectSync", () => {
  beforeEach(() => {
    queues.docs = [];
    queues.drive = [];
    runners.docs = new ConnectivitySyncRunner(async () => queues.docs.shift() ?? empty);
    runners.drive = new ConnectivitySyncRunner(async () => queues.drive.shift() ?? empty);
    hooks.reconnect = [];
    hooks.flush = undefined;
  });

  it("counts a queued rename another flush sent before the home's own spread flush", async () => {
    // Every Docs page sends the queues at once on reconnect; the home's own
    // flush runs after a random wait and then finds them empty (#2288).
    const { result } = renderHook(() => useDocsHomeReconnectSync("admin", async () => undefined));
    reconnect();
    queues.drive.push({ flushed: 1, failed: 0 });
    await runners.docs!.flush();
    await runners.drive!.flush();

    await hooks.flush!();
    expect(result.current.landed()).toBe(true);
  });

  it("says nothing landed when the reconnect had nothing queued", async () => {
    const { result } = renderHook(() => useDocsHomeReconnectSync("admin", async () => undefined));
    reconnect();
    await hooks.flush!();
    expect(result.current.landed()).toBe(false);
  });

  it("says nothing landed when a queued change failed", async () => {
    const { result } = renderHook(() => useDocsHomeReconnectSync("admin", async () => undefined));
    reconnect();
    queues.drive.push({ flushed: 1, failed: 1 });
    await hooks.flush!();
    expect(result.current.landed()).toBe(false);
  });

  it("says changes landed when a later run sent the rows an earlier run failed on", async () => {
    const { result } = renderHook(() => useDocsHomeReconnectSync("admin", async () => undefined));
    reconnect();
    queues.drive.push({ flushed: 0, failed: 1 }, { flushed: 1, failed: 0 });
    await runners.drive!.flush();
    expect(result.current.landed()).toBe(false);
    await runners.drive!.flush();
    expect(result.current.landed()).toBe(true);
  });

  it("starts a new count on each reconnect", async () => {
    const { result } = renderHook(() => useDocsHomeReconnectSync("admin", async () => undefined));
    reconnect();
    queues.drive.push({ flushed: 1, failed: 0 });
    await hooks.flush!();
    expect(result.current.landed()).toBe(true);

    reconnect();
    await hooks.flush!();
    expect(result.current.landed()).toBe(false);
  });

  it("stops listening once unmounted", async () => {
    const { result, unmount } = renderHook(() =>
      useDocsHomeReconnectSync("admin", async () => undefined),
    );
    const landed = result.current.landed;
    reconnect();
    unmount();
    queues.drive.push({ flushed: 1, failed: 0 });
    await runners.drive!.flush();
    expect(landed()).toBe(false);
  });
});
