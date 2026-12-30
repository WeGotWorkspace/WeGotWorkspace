import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  askShellFillStatus,
  loadedAssetUrls,
  parseShellFillMessage,
  SHELL_FILL_NUDGE,
  startShellFillNudges,
  WGW_SHELL_FILL_MESSAGE,
} from "./sw-shell-fill-message";

describe("parseShellFillMessage", () => {
  it("reads start and status messages", () => {
    expect(
      parseShellFillMessage({ type: WGW_SHELL_FILL_MESSAGE, action: "start", loaded: ["a", 3] }),
    ).toEqual({ type: WGW_SHELL_FILL_MESSAGE, action: "start", loaded: ["a"] });
    expect(parseShellFillMessage({ type: WGW_SHELL_FILL_MESSAGE, action: "start" })).toEqual({
      type: WGW_SHELL_FILL_MESSAGE,
      action: "start",
      loaded: [],
    });
    expect(parseShellFillMessage({ type: WGW_SHELL_FILL_MESSAGE, action: "status" })).toEqual({
      type: WGW_SHELL_FILL_MESSAGE,
      action: "status",
    });
  });

  it("ignores other messages", () => {
    expect(parseShellFillMessage({ type: "SKIP_WAITING" })).toBeNull();
    expect(parseShellFillMessage({ type: WGW_SHELL_FILL_MESSAGE, action: "go" })).toBeNull();
    expect(parseShellFillMessage(null)).toBeNull();
    expect(parseShellFillMessage("wgw-shell-fill")).toBeNull();
  });

  it("caps the list of loaded URLs", () => {
    const loaded = Array.from({ length: 900 }, (_, index) => `/assets/${index}.js`);
    const parsed = parseShellFillMessage({ type: WGW_SHELL_FILL_MESSAGE, action: "start", loaded });
    expect(parsed?.action === "start" && parsed.loaded).toHaveLength(500);
  });
});

describe("loadedAssetUrls", () => {
  it("keeps same-origin files without their query, and drops API calls", () => {
    const origin = "https://suite.test";
    expect(
      loadedAssetUrls(
        [
          { name: `${origin}/assets/index-1.js` },
          { name: `${origin}/assets/index-1.js` },
          { name: `${origin}/app-icons/home.svg?v=2` },
          { name: `${origin}/api/v1/me` },
          { name: "https://other.test/x.js" },
        ],
        origin,
      ),
    ).toEqual([`${origin}/assets/index-1.js`, `${origin}/app-icons/home.svg`]);
  });
});

function fakeWorker(answer: (message: unknown) => unknown) {
  const posted: unknown[] = [];
  return {
    posted,
    postMessage(message: unknown, transfer?: Transferable[]) {
      posted.push(message);
      const port = transfer?.[0] as MessagePort | undefined;
      const reply = answer(message);
      if (port && reply !== undefined) port.postMessage(reply);
    },
  };
}

describe("askShellFillStatus", () => {
  it("returns the worker's answer", async () => {
    const worker = fakeWorker(() => ({ done: true, state: "done" }));
    await expect(askShellFillStatus(worker)).resolves.toEqual({ done: true, state: "done" });
    expect(worker.posted).toEqual([{ type: WGW_SHELL_FILL_MESSAGE, action: "status" }]);
  });

  it("returns null without a worker or without an answer", async () => {
    await expect(askShellFillStatus(null)).resolves.toBeNull();
    await expect(
      askShellFillStatus(
        fakeWorker(() => undefined),
        10,
      ),
    ).resolves.toBeNull();
  });
});

describe("startShellFillNudges", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  function setup(done: () => boolean, controlled = true) {
    const worker = fakeWorker((message) =>
      (message as { action?: string }).action === "status" ? { done: done() } : undefined,
    );
    const listeners = new Map<string, () => void>();
    const container = {
      controller: controlled ? worker : null,
      addEventListener: (type: string, listener: () => void) => listeners.set(type, listener),
    };
    const page = {
      addEventListener: (type: string, listener: () => void) => listeners.set(type, listener),
      setTimeout: (handler: () => void, ms: number) => setTimeout(handler, ms),
      setInterval: (handler: () => void, ms: number) => setInterval(handler, ms),
      clearInterval: (id: unknown) => clearInterval(id as ReturnType<typeof setInterval>),
    };
    startShellFillNudges(container, page as never, () => ["https://suite.test/assets/a.js"]);
    const starts = () => worker.posted.filter((m) => (m as { action?: string }).action === "start");
    return { worker, container, listeners, starts };
  }

  it("nudges at once under a worker, then every minute until the worker is done", async () => {
    let done = false;
    const { starts } = setup(() => done);
    // The worker may have taken control before this module loaded (no controllerchange).
    await vi.advanceTimersByTimeAsync(0);
    expect(starts()).toEqual([
      {
        type: WGW_SHELL_FILL_MESSAGE,
        action: "start",
        loaded: ["https://suite.test/assets/a.js"],
      },
    ]);
    await vi.advanceTimersByTimeAsync(SHELL_FILL_NUDGE.everyMs);
    expect(starts()).toHaveLength(2);
    done = true;
    await vi.advanceTimersByTimeAsync(SHELL_FILL_NUDGE.everyMs);
    expect(starts()).toHaveLength(3);
    await vi.advanceTimersByTimeAsync(SHELL_FILL_NUDGE.everyMs * 3);
    expect(starts()).toHaveLength(3);
  });

  it("nudges when the connection returns", async () => {
    const { starts, listeners } = setup(() => false);
    const before = starts().length;
    listeners.get("online")?.();
    expect(starts()).toHaveLength(before + 1);
  });

  it("waits for a worker to take control on a first visit", async () => {
    const { starts, listeners, container, worker } = setup(() => false, false);
    await vi.advanceTimersByTimeAsync(SHELL_FILL_NUDGE.firstDelayMs);
    expect(starts()).toHaveLength(0);
    expect(worker.posted).toHaveLength(0);
    container.controller = worker;
    listeners.get("controllerchange")?.();
    // No delay: the page's own files are not cached by anything else.
    expect(starts()).toHaveLength(1);
  });
});
