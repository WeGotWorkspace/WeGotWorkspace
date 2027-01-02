import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { DriveShareAtPath } from "@wgw/openapi-types/drive-types";
import type { DriveShareOperations } from "@/lib/files/drive-types";
import { mockDriveShareAtPath } from "@/lib/api/mock/drive-share-fixtures";
import { ownHomeRights, useDriveShareMyRights } from "./use-drive-share-my-rights";
import type { UseDriveShareMyRightsResult } from "./use-drive-share-my-rights";

const env = vi.hoisted(() => ({
  online: true,
  remembered: new Map<string, unknown>(),
  pulls: [] as (() => Promise<unknown>)[],
}));
vi.mock("@/hooks/use-connectivity", () => ({
  useConnectivity: () => ({ online: env.online, offlineReason: env.online ? null : "device" }),
}));
vi.mock("./share-rights-memory", () => ({
  rememberShareRights: vi.fn(async (user: string, path: string, rights: unknown) => {
    env.remembered.set(`${user}:${path}`, rights);
  }),
  recallShareRights: vi.fn(async (user: string, path: string) => {
    return env.remembered.get(`${user}:${path}`) ?? null;
  }),
  forgetShareRights: vi.fn(async (user: string, path: string) => {
    env.remembered.delete(`${user}:${path}`);
  }),
}));
// A push ring, as the FileShare subscription would deliver it.
vi.mock("@/lib/live/use-live-pull", () => ({
  useLivePull: (_name: string, pull: () => Promise<unknown>, opts?: { enabled?: boolean }) => {
    if (opts?.enabled !== false) env.pulls.push(pull);
  },
}));

/** Sheets' rule (sheets-app.tsx): locked unless the rights say it may edit. */
function sheetsLocked(rights: UseDriveShareMyRightsResult): boolean {
  return rights.myRights ? rights.myRights.mayEditContent !== true : rights.loading;
}

const editRights = { ...viewRightsBase(), mayEditContent: true, mayComment: true };

function viewRightsBase() {
  return {
    mayView: true,
    mayComment: false,
    mayReview: false,
    mayEditContent: false,
    mayManageStructure: false,
    mayShare: false,
  };
}

beforeEach(() => {
  env.online = true;
  env.remembered.clear();
  env.pulls.length = 0;
});

afterEach(() => {
  vi.useRealTimers();
});

const viewRights = {
  mayView: true,
  mayComment: false,
  mayReview: false,
  mayEditContent: false,
  mayManageStructure: false,
  mayShare: false,
};

function mockAtPath(myRights: DriveShareAtPath["myRights"]): DriveShareOperations {
  const atPath: DriveShareAtPath = {
    ...mockDriveShareAtPath,
    path: "/users/bob/docs/plan.md",
    myRights,
  };
  return {
    getAtPath: vi.fn(async () => atPath),
  } as unknown as DriveShareOperations;
}

describe("useDriveShareMyRights", () => {
  it("returns view-only myRights from at-path", async () => {
    const operations = mockAtPath(viewRights);
    const { result } = renderHook(() =>
      useDriveShareMyRights({
        path: "/users/bob/docs/plan.md",
        operations,
        enabled: true,
      }),
    );

    await waitFor(() => {
      expect(result.current.myRights).toEqual(viewRights);
    });
    expect(result.current.mayShare).toBe(false);
    expect(result.current.mayManageStructure).toBe(false);
    expect(operations.getAtPath).toHaveBeenCalled();
  });

  it("stays null when disabled", () => {
    const operations = mockAtPath(viewRights);
    const { result } = renderHook(() =>
      useDriveShareMyRights({
        path: "/users/bob/docs/plan.md",
        operations,
        enabled: false,
      }),
    );

    expect(result.current.myRights).toBeNull();
    expect(result.current.mayShare).toBeUndefined();
    expect(result.current.mayManageStructure).toBeUndefined();
    expect(operations.getAtPath).not.toHaveBeenCalled();
  });

  it("resolves the owner's own file at once, without a request", () => {
    const operations = mockAtPath(viewRights);
    const seen: (boolean | undefined)[] = [];
    const { result } = renderHook(() => {
      const rights = useDriveShareMyRights({
        path: "/users/Demo.User/sheets/budget.ycsv",
        operations,
        username: "demo.user",
      });
      seen.push(rights.myRights?.mayEditContent);
      return rights;
    });

    expect(seen[0]).toBe(true);
    expect(result.current.myRights?.mayComment).toBe(true);
    expect(result.current.mayShare).toBe(true);
    expect(result.current.loading).toBe(false);
    expect(operations.getAtPath).not.toHaveBeenCalled();
  });

  it("asks the server for someone else's file, a Team's, Notes and the drive root", () => {
    expect(ownHomeRights("/users/bob/plan.md", "demo.user")).toBeNull();
    expect(ownHomeRights("/groups/team/plan.md", "demo.user")).toBeNull();
    expect(ownHomeRights("/users/demo.user/.notes/a.md", "demo.user")).toBeNull();
    expect(ownHomeRights("/users/demo.user", "demo.user")).toBeNull();
    expect(ownHomeRights("/users/demo.user/plan.md", "")).toBeNull();
    expect(ownHomeRights("users/demo.user/plan.md/", "demo.user")?.mayEditContent).toBe(true);
  });

  it("is loading from the first render until the answer, with no rights in between", async () => {
    const operations = mockAtPath(viewRights);
    const states: { rights: unknown; loading: boolean }[] = [];
    const { result } = renderHook(() => {
      const rights = useDriveShareMyRights({
        path: "/users/bob/docs/plan.md",
        operations,
        username: "demo.user",
      });
      states.push({ rights: rights.myRights, loading: rights.loading });
      return rights;
    });

    expect(states[0]).toEqual({ rights: null, loading: true });
    await waitFor(() => expect(result.current.myRights).toEqual(viewRights));
    // Never a rights object other than the answer, never "not loading" without one.
    for (const state of states) {
      if (state.rights === null) expect(state.loading).toBe(true);
      else expect(state.rights).toEqual(viewRights);
    }
  });

  it("does not show the previous file's rights for the next file", async () => {
    let answer: (value: DriveShareAtPath) => void = () => undefined;
    const getAtPath = vi.fn(async (path: string) =>
      path.endsWith("view.md")
        ? { ...mockDriveShareAtPath, path, myRights: viewRights }
        : new Promise<DriveShareAtPath>((resolve) => {
            answer = resolve;
          }),
    );
    const operations = { getAtPath } as unknown as DriveShareOperations;
    const { result, rerender } = renderHook(
      ({ path }) => useDriveShareMyRights({ path, operations }),
      { initialProps: { path: "/users/bob/view.md" } },
    );
    await waitFor(() => expect(result.current.myRights).toEqual(viewRights));

    rerender({ path: "/users/bob/edit.md" });
    expect(result.current.myRights).toBeNull();
    expect(result.current.loading).toBe(true);

    const editRights = { ...viewRights, mayEditContent: true, mayComment: true };
    await act(async () => {
      answer({ ...mockDriveShareAtPath, path: "/users/bob/edit.md", myRights: editRights });
    });
    expect(result.current.myRights).toEqual(editRights);
  });

  describe("stays locked until rights for this path are known", () => {
    const PATH = "/users/bob/sheets/budget.ycsv";

    function track(operations: DriveShareOperations) {
      const locks: boolean[] = [];
      const view = renderHook(() => {
        const rights = useDriveShareMyRights({ path: PATH, operations, username: "demo.user" });
        locks.push(sheetsLocked(rights));
        return rights;
      });
      return { ...view, locks };
    }

    it("a failed first read, then an edit answer: locked until the answer, never again after", async () => {
      vi.useFakeTimers();
      const getAtPath = vi
        .fn()
        .mockRejectedValueOnce(new Error("blocked"))
        .mockResolvedValueOnce({ ...mockDriveShareAtPath, path: PATH, myRights: editRights })
        .mockRejectedValueOnce(new Error("blocked"));
      const { result, locks } = track({ getAtPath } as unknown as DriveShareOperations);
      await act(async () => {});
      expect(getAtPath).toHaveBeenCalledTimes(1);
      expect(locks.every(Boolean)).toBe(true);

      await act(async () => vi.advanceTimersByTime(1_000));
      expect(result.current.myRights).toEqual(editRights);
      const unlockedAt = locks.indexOf(false);
      expect(locks.slice(0, unlockedAt).every(Boolean)).toBe(true);

      // A later read (a push ring) that fails does not lock it again.
      await act(async () => {
        await env.pulls.at(-1)?.();
      });
      expect(getAtPath).toHaveBeenCalledTimes(3);
      expect(locks.slice(unlockedAt).some(Boolean)).toBe(false);
    });

    it("view-only with a failed first read is never editable, not even briefly", async () => {
      vi.useFakeTimers();
      const getAtPath = vi
        .fn()
        .mockRejectedValueOnce(new Error("blocked"))
        .mockResolvedValueOnce({ ...mockDriveShareAtPath, path: PATH, myRights: viewRights });
      const { result, locks } = track({ getAtPath } as unknown as DriveShareOperations);
      await act(async () => {});
      await act(async () => vi.advanceTimersByTime(1_000));
      expect(result.current.myRights).toEqual(viewRights);
      expect(locks.length).toBeGreaterThan(2);
      expect(locks.every(Boolean)).toBe(true);
    });

    it("offline with remembered edit rights opens editable", async () => {
      env.remembered.set(`demo.user:${PATH}`, editRights);
      env.online = false;
      const getAtPath = vi.fn().mockRejectedValue(new Error("offline"));
      const { result, locks } = track({ getAtPath } as unknown as DriveShareOperations);
      await waitFor(() => expect(result.current.myRights).toEqual(editRights));
      expect(locks.at(-1)).toBe(false);
    });

    it("offline with remembered view rights stays locked", async () => {
      env.remembered.set(`demo.user:${PATH}`, viewRights);
      env.online = false;
      const getAtPath = vi.fn().mockRejectedValue(new Error("offline"));
      const { result, locks } = track({ getAtPath } as unknown as DriveShareOperations);
      await waitFor(() => expect(result.current.myRights).toEqual(viewRights));
      expect(locks.every(Boolean)).toBe(true);
    });

    it("offline without remembered rights stays locked", async () => {
      env.online = false;
      const getAtPath = vi.fn().mockRejectedValue(new Error("offline"));
      const { result, locks } = track({ getAtPath } as unknown as DriveShareOperations);
      await waitFor(() => expect(getAtPath).toHaveBeenCalled());
      await act(async () => {});
      expect(result.current.myRights).toBeNull();
      expect(locks.every(Boolean)).toBe(true);
    });

    it("remembers each answer for the next offline open", async () => {
      const getAtPath = vi
        .fn()
        .mockResolvedValue({ ...mockDriveShareAtPath, path: PATH, myRights: editRights });
      track({ getAtPath } as unknown as DriveShareOperations);
      await waitFor(() => expect(env.remembered.get(`demo.user:${PATH}`)).toEqual(editRights));
    });

    it("the owner's own file is editable at once offline", () => {
      env.online = false;
      const getAtPath = vi.fn();
      const locks: boolean[] = [];
      renderHook(() => {
        const rights = useDriveShareMyRights({
          path: "/users/demo.user/budget.ycsv",
          operations: { getAtPath } as unknown as DriveShareOperations,
          username: "demo.user",
        });
        locks.push(sheetsLocked(rights));
        return rights;
      });
      expect(locks.every((locked) => !locked)).toBe(true);
      expect(getAtPath).not.toHaveBeenCalled();
    });
  });

  describe("the server's answer wins over memory", () => {
    const PATH = "/users/bob/sheets/budget.ycsv";
    const status = (code: number) => Object.assign(new Error(`failed (${code})`), { status: code });

    /** Opened offline on remembered edit rights, then the connection comes back. */
    async function openOfflineThenReconnect(onlineRead: () => Promise<unknown>) {
      env.remembered.set(`demo.user:${PATH}`, editRights);
      env.online = false;
      const getAtPath = vi
        .fn()
        .mockRejectedValueOnce(new TypeError("Failed to fetch"))
        .mockImplementation(onlineRead);
      const operations = { getAtPath } as unknown as DriveShareOperations;
      const locks: boolean[] = [];
      const view = renderHook(() => {
        const rights = useDriveShareMyRights({ path: PATH, operations, username: "demo.user" });
        locks.push(sheetsLocked(rights));
        return rights;
      });
      await waitFor(() => expect(view.result.current.myRights).toEqual(editRights));
      expect(locks.at(-1)).toBe(false);

      env.online = true;
      view.rerender();
      await waitFor(() => expect(getAtPath).toHaveBeenCalledTimes(2));
      await act(async () => {});
      return { ...view, locks, getAtPath };
    }

    it("a refusal (no rights for the path) locks and forgets the kept rights", async () => {
      const { result, locks } = await openOfflineThenReconnect(() => Promise.reject(status(403)));
      expect(result.current.refused).toBe(true);
      expect(result.current.myRights).toBeNull();
      expect(locks.at(-1)).toBe(true);
      expect(env.remembered.has(`demo.user:${PATH}`)).toBe(false);
    });

    it("not found locks too", async () => {
      const { result, locks } = await openOfflineThenReconnect(() => Promise.reject(status(404)));
      expect(result.current.refused).toBe(true);
      expect(locks.at(-1)).toBe(true);
    });

    it("a network error keeps the kept rights", async () => {
      const { result } = await openOfflineThenReconnect(() =>
        Promise.reject(new TypeError("Failed to fetch")),
      );
      expect(result.current.refused).toBe(false);
      expect(result.current.myRights).toEqual(editRights);
    });

    it("a server error keeps the kept rights", async () => {
      const { result } = await openOfflineThenReconnect(() => Promise.reject(status(503)));
      expect(result.current.myRights).toEqual(editRights);
    });

    it("an answer replaces the kept rights", async () => {
      const { result } = await openOfflineThenReconnect(async () => ({
        ...mockDriveShareAtPath,
        path: PATH,
        myRights: viewRights,
      }));
      await waitFor(() => expect(result.current.myRights).toEqual(viewRights));
      expect(env.remembered.get(`demo.user:${PATH}`)).toEqual(viewRights);
    });
  });
});
