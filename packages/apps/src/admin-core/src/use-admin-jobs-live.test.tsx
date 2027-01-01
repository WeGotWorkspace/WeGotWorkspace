import { act, cleanup, renderHook } from "@testing-library/react";
import { useRef, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createAdminAppBootstrap } from "@/lib/api/mock/admin-bootstrap";
import type { JmapPushHubLike } from "@/lib/api/wgw/use-jmap-state-change";
import type {
  AdminSearchReindexState,
  AdminUpdateBackupItem,
  AdminUpdateProgress,
  AdminUpdateState,
} from "@/lib/models/admin-types";
import {
  ADMIN_JOB_IDLE_POLL_MS,
  ADMIN_JOB_RUNNING_POLL_MS,
  useAdminJobsLive,
} from "@/admin-core/src/use-admin-jobs-live";

type Listener = (states: Record<string, string>, accountId?: string) => Promise<boolean> | boolean;

/** A push hub the test connects and rings by hand. */
function fakePushHub(initiallyConnected: boolean) {
  const listeners: Array<{ types: readonly string[]; listener: Listener }> = [];
  const statusListeners = new Set<(connected: boolean) => void>();
  let connected = initiallyConnected;
  const hub = {
    get connected() {
      return connected;
    },
    subscribe: (types: readonly string[], listener: Listener) => {
      const entry = { types, listener };
      listeners.push(entry);
      return () => {
        listeners.splice(listeners.indexOf(entry), 1);
      };
    },
    subscribeStatus: (listener: (connected: boolean) => void) => {
      statusListeners.add(listener);
      return () => statusListeners.delete(listener);
    },
  } as unknown as JmapPushHubLike;
  return {
    hub,
    setConnected(next: boolean) {
      connected = next;
      for (const listener of statusListeners) listener(next);
    },
    async ring(type: string, state: string) {
      return Promise.all(
        listeners
          .filter((entry) => entry.types.includes(type))
          .map((entry) => entry.listener({ [type]: state }, "alice")),
      );
    },
  };
}

const idle: AdminUpdateProgress = {
  inProgress: false,
  phase: null,
  current: null,
  download: null,
  phaseProgress: null,
  cancelRequested: false,
  cancelAllowed: false,
};

const running: AdminUpdateProgress = {
  ...idle,
  inProgress: true,
  phase: "extracting",
  current: { from: "1.0.0", to: "1.1.0", at: "2026-11-18T10:00:00Z" },
  phaseProgress: { completed: 5, total: 10, percent: 50, updatedAt: "2026-11-18T10:00:01Z" },
  cancelAllowed: true,
};

function renderLive(
  initial: { updates: AdminUpdateState; searchReindex: AdminSearchReindexState },
  operations: {
    refreshJobProgress: () => Promise<{
      update: AdminUpdateProgress;
      searchReindex: AdminSearchReindexState;
    }>;
    refreshUpdateState: () => Promise<AdminUpdateState>;
    refreshBackups: () => Promise<AdminUpdateBackupItem[]>;
  },
  hub: JmapPushHubLike | null,
) {
  return renderHook(() => {
    const [updates, setUpdates] = useState(initial.updates);
    const [searchReindex, setSearchReindex] = useState(initial.searchReindex);
    const applyRequestPendingRef = useRef(false);
    useAdminJobsLive({
      operations,
      updatesInProgress: updates.inProgress,
      searchInProgress: searchReindex.inProgress,
      setUpdates,
      setSearchReindex,
      applyRequestPendingRef,
      hub,
    });
    return { updates, searchReindex };
  });
}

async function advance(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

describe("useAdminJobsLive (#3231)", () => {
  let base: ReturnType<typeof createAdminAppBootstrap>["data"];

  beforeEach(() => {
    vi.useFakeTimers();
    base = createAdminAppBootstrap().data;
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it("reads nothing on a timer while push is healthy, even during an update", async () => {
    const push = fakePushHub(true);
    const refreshJobProgress = vi.fn(async () => ({
      update: running,
      searchReindex: base.searchReindex,
    }));
    renderLive(
      { updates: { ...base.updates, ...running }, searchReindex: base.searchReindex },
      {
        refreshJobProgress,
        refreshUpdateState: vi.fn(async () => base.updates),
        refreshBackups: vi.fn(async () => []),
      },
      push.hub,
    );
    await advance(ADMIN_JOB_IDLE_POLL_MS * 2);
    expect(refreshJobProgress).not.toHaveBeenCalled();
  });

  it("an AdminJob ring shows the new progress", async () => {
    const push = fakePushHub(true);
    const refreshJobProgress = vi.fn(async () => ({
      update: running,
      searchReindex: base.searchReindex,
    }));
    const { result } = renderLive(
      { updates: { ...base.updates, ...idle }, searchReindex: base.searchReindex },
      {
        refreshJobProgress,
        refreshUpdateState: vi.fn(async () => base.updates),
        refreshBackups: vi.fn(async () => []),
      },
      push.hub,
    );
    await act(async () => {
      await push.ring("AdminJob", "s1");
    });
    expect(refreshJobProgress).toHaveBeenCalledTimes(1);
    expect(result.current.updates.inProgress).toBe(true);
    expect(result.current.updates.phaseProgress?.percent).toBe(50);
  });

  it("reads the full update state once when a run ends", async () => {
    const push = fakePushHub(true);
    const finished = { ...base.updates, ...idle, installedVersion: "1.1.0" };
    const refreshUpdateState = vi.fn(async () => finished);
    const { result } = renderLive(
      { updates: { ...base.updates, ...running }, searchReindex: base.searchReindex },
      {
        refreshJobProgress: vi.fn(async () => ({
          update: idle,
          searchReindex: base.searchReindex,
        })),
        refreshUpdateState,
        refreshBackups: vi.fn(async () => []),
      },
      push.hub,
    );
    await act(async () => {
      await push.ring("AdminJob", "s2");
    });
    expect(refreshUpdateState).toHaveBeenCalledTimes(1);
    expect(result.current.updates.installedVersion).toBe("1.1.0");
  });

  it("an AdminBackup ring re-reads the backups", async () => {
    const push = fakePushHub(true);
    const backups: AdminUpdateBackupItem[] = [];
    const refreshBackups = vi.fn(async () => backups);
    const { result } = renderLive(
      { updates: base.updates, searchReindex: base.searchReindex },
      {
        refreshJobProgress: vi.fn(async () => ({
          update: idle,
          searchReindex: base.searchReindex,
        })),
        refreshUpdateState: vi.fn(async () => base.updates),
        refreshBackups,
      },
      push.hub,
    );
    await act(async () => {
      await push.ring("AdminBackup", "b1");
    });
    expect(refreshBackups).toHaveBeenCalledTimes(1);
    expect(result.current.updates.backups).toEqual([]);
  });

  it("polls only while push is down: fast during a run, once a minute when idle", async () => {
    const push = fakePushHub(false);
    const refreshJobProgress = vi.fn(async () => ({
      update: running,
      searchReindex: base.searchReindex,
    }));
    renderLive(
      { updates: { ...base.updates, ...running }, searchReindex: base.searchReindex },
      {
        refreshJobProgress,
        refreshUpdateState: vi.fn(async () => base.updates),
        refreshBackups: vi.fn(async () => []),
      },
      push.hub,
    );
    await advance(ADMIN_JOB_RUNNING_POLL_MS * 3);
    expect(refreshJobProgress).toHaveBeenCalledTimes(3);
    act(() => push.setConnected(true));
    await advance(ADMIN_JOB_RUNNING_POLL_MS * 3);
    expect(refreshJobProgress).toHaveBeenCalledTimes(3);
  });

  it("idle with push down reads once a minute", async () => {
    const push = fakePushHub(false);
    const refreshJobProgress = vi.fn(async () => ({
      update: idle,
      searchReindex: base.searchReindex,
    }));
    renderLive(
      {
        updates: { ...base.updates, ...idle },
        searchReindex: { ...base.searchReindex, inProgress: false },
      },
      {
        refreshJobProgress,
        refreshUpdateState: vi.fn(async () => base.updates),
        refreshBackups: vi.fn(async () => []),
      },
      push.hub,
    );
    await advance(ADMIN_JOB_IDLE_POLL_MS - 1);
    expect(refreshJobProgress).not.toHaveBeenCalled();
    await advance(1);
    expect(refreshJobProgress).toHaveBeenCalledTimes(1);
  });
});
