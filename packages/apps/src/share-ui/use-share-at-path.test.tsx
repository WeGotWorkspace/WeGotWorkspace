import { afterEach, describe, expect, it, vi } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { DriveShareAtPath } from "@wgw/openapi-types/drive-types";
import type { DriveShareOperations } from "@/lib/files/drive-types";
import { mockDriveShareAtPath } from "@/lib/api/mock/drive-share-fixtures";
import { isFinalShareRefusal, shareReadRetryMs, useShareAtPath } from "./use-share-at-path";

const connectivity = vi.hoisted(() => ({ online: true }));
vi.mock("@/hooks/use-connectivity", () => ({
  useConnectivity: () => ({
    online: connectivity.online,
    offlineReason: connectivity.online ? null : "device",
  }),
}));

const PATH = "/users/bob/plan.md";

function rights(mayEditContent: boolean): DriveShareAtPath["myRights"] {
  return {
    mayView: true,
    mayComment: mayEditContent,
    mayReview: mayEditContent,
    mayEditContent,
    mayManageStructure: false,
    mayShare: false,
  };
}

function answerFor(mayEditContent: boolean): DriveShareAtPath {
  return { ...mockDriveShareAtPath, path: PATH, myRights: rights(mayEditContent) };
}

/** getAtPath whose answers the test hands out, one per call. */
function heldReads() {
  const resolvers: ((value: DriveShareAtPath) => void)[] = [];
  const getAtPath = vi.fn(
    () =>
      new Promise<DriveShareAtPath>((resolve) => {
        resolvers.push(resolve);
      }),
  );
  return { operations: { getAtPath } as unknown as DriveShareOperations, getAtPath, resolvers };
}

describe("useShareAtPath", () => {
  it("is loading on the first render, before its effect has asked", () => {
    const { operations } = heldReads();
    const { result } = renderHook(() => useShareAtPath({ path: PATH, operations }));
    expect(result.current.data).toBeNull();
    expect(result.current.loading).toBe(true);
  });

  it("shows the first answer in while a second read (a push ring) still runs", async () => {
    const { operations, getAtPath, resolvers } = heldReads();
    const { result } = renderHook(() => useShareAtPath({ path: PATH, operations }));
    await waitFor(() => expect(getAtPath).toHaveBeenCalledTimes(1));

    void result.current.refetch();
    expect(getAtPath).toHaveBeenCalledTimes(2);

    await act(async () => resolvers[0]!(answerFor(true)));
    expect(result.current.data?.myRights.mayEditContent).toBe(true);

    await act(async () => resolvers[1]!(answerFor(false)));
    expect(result.current.data?.myRights.mayEditContent).toBe(false);
    expect(result.current.loading).toBe(false);
  });

  it("never lets an older answer replace a newer one", async () => {
    const { operations, getAtPath, resolvers } = heldReads();
    const { result } = renderHook(() => useShareAtPath({ path: PATH, operations }));
    await waitFor(() => expect(getAtPath).toHaveBeenCalledTimes(1));
    void result.current.refetch();

    await act(async () => resolvers[1]!(answerFor(false)));
    await act(async () => resolvers[0]!(answerFor(true)));
    expect(result.current.data?.myRights.mayEditContent).toBe(false);
  });

  it("keeps the answer shown when a re-read fails", async () => {
    const getAtPath = vi
      .fn()
      .mockResolvedValueOnce(answerFor(true))
      .mockRejectedValueOnce(new Error("offline"));
    const operations = { getAtPath } as unknown as DriveShareOperations;
    const { result } = renderHook(() => useShareAtPath({ path: PATH, operations }));
    await waitFor(() => expect(result.current.data).not.toBeNull());

    await act(async () => {
      await result.current.refetch();
    });
    expect(result.current.data?.myRights.mayEditContent).toBe(true);
    expect(result.current.error).toBe("offline");
  });

  it("still shows an older success after a newer read failed", async () => {
    let resolveFirst!: (value: DriveShareAtPath) => void;
    const getAtPath = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise<DriveShareAtPath>((resolve) => {
            resolveFirst = resolve;
          }),
      )
      .mockRejectedValueOnce(new Error("offline"));
    const operations = { getAtPath } as unknown as DriveShareOperations;
    const { result } = renderHook(() => useShareAtPath({ path: PATH, operations }));
    await waitFor(() => expect(getAtPath).toHaveBeenCalledTimes(1));

    await act(async () => {
      await result.current.refetch();
    });
    await act(async () => resolveFirst(answerFor(false)));

    expect(result.current.data?.myRights.mayEditContent).toBe(false);
    expect(result.current.error).toBeNull();
    expect(result.current.loading).toBe(false);
  });

  it("is idle and empty when disabled", () => {
    const { operations, getAtPath } = heldReads();
    const { result } = renderHook(() => useShareAtPath({ path: PATH, operations, enabled: false }));
    expect(result.current).toMatchObject({ data: null, loading: false, error: null });
    expect(getAtPath).not.toHaveBeenCalled();
  });

  describe("retry", () => {
    afterEach(() => {
      vi.useRealTimers();
      connectivity.online = true;
    });

    it("backs off 1 s, doubling, up to 30 s", () => {
      expect([1, 2, 3, 6, 20].map(shareReadRetryMs)).toEqual([1_000, 2_000, 4_000, 30_000, 30_000]);
    });

    it("reads again after a failed read until an answer comes", async () => {
      vi.useFakeTimers();
      const getAtPath = vi
        .fn()
        .mockRejectedValueOnce(new Error("blocked"))
        .mockRejectedValueOnce(new Error("blocked"))
        .mockResolvedValueOnce(answerFor(true));
      const operations = { getAtPath } as unknown as DriveShareOperations;
      const { result } = renderHook(() => useShareAtPath({ path: PATH, operations }));
      await act(async () => {});
      expect(result.current.error).toBe("blocked");

      await act(async () => vi.advanceTimersByTime(1_000));
      expect(getAtPath).toHaveBeenCalledTimes(2);
      await act(async () => vi.advanceTimersByTime(2_000));
      expect(getAtPath).toHaveBeenCalledTimes(3);
      expect(result.current.data?.myRights.mayEditContent).toBe(true);

      await act(async () => vi.advanceTimersByTime(60_000));
      expect(getAtPath).toHaveBeenCalledTimes(3);
    });

    it("does not retry a refusal", async () => {
      vi.useFakeTimers();
      const refusal = Object.assign(new Error("forbidden"), { status: 403 });
      const getAtPath = vi.fn().mockRejectedValue(refusal);
      const operations = { getAtPath } as unknown as DriveShareOperations;
      renderHook(() => useShareAtPath({ path: PATH, operations }));
      await act(async () => vi.advanceTimersByTime(60_000));
      expect(getAtPath).toHaveBeenCalledTimes(1);
    });

    it("waits while offline and reads at once when the connection is back", async () => {
      connectivity.online = false;
      const getAtPath = vi
        .fn()
        .mockRejectedValueOnce(new Error("offline"))
        .mockResolvedValueOnce(answerFor(false));
      const operations = { getAtPath } as unknown as DriveShareOperations;
      const { result, rerender } = renderHook(() => useShareAtPath({ path: PATH, operations }));
      await waitFor(() => expect(result.current.error).toBe("offline"));

      connectivity.online = true;
      rerender();
      await waitFor(() => expect(result.current.data?.myRights.mayEditContent).toBe(false));
      expect(getAtPath).toHaveBeenCalledTimes(2);
    });
  });

  describe("a refusal", () => {
    const status = (code: number) => Object.assign(new Error(`failed (${code})`), { status: code });

    it("is a 403 or 404; other 4xx, a network error, a timeout, a rate limit and a 5xx are not", () => {
      expect([403, 404].map((code) => isFinalShareRefusal(status(code)))).toEqual([true, true]);
      expect(
        [400, 401, 408, 410, 429, 500, 503].map((code) => isFinalShareRefusal(status(code))),
      ).toEqual([false, false, false, false, false, false, false]);
      expect(isFinalShareRefusal(new TypeError("Failed to fetch"))).toBe(false);
    });

    it("keeps the answer shown and retries after a 400 or a 401", async () => {
      vi.useFakeTimers();
      try {
        const getAtPath = vi
          .fn()
          .mockResolvedValueOnce(answerFor(true))
          .mockRejectedValueOnce(status(400))
          .mockRejectedValueOnce(status(401))
          .mockResolvedValue(answerFor(true));
        const operations = { getAtPath } as unknown as DriveShareOperations;
        const { result } = renderHook(() => useShareAtPath({ path: PATH, operations }));
        await act(async () => {});
        await act(async () => {
          await result.current.refetch();
        });
        expect(result.current.refused).toBe(false);
        expect(result.current.data?.myRights.mayEditContent).toBe(true);

        await act(async () => vi.advanceTimersByTime(1_000));
        expect(getAtPath).toHaveBeenCalledTimes(3);
        expect(result.current.refused).toBe(false);
        expect(result.current.data?.myRights.mayEditContent).toBe(true);

        await act(async () => vi.advanceTimersByTime(2_000));
        expect(getAtPath).toHaveBeenCalledTimes(4);
        expect(result.current.refused).toBe(false);
      } finally {
        vi.useRealTimers();
      }
    });

    it("replaces the answer shown, and an older read still in flight cannot bring it back", async () => {
      const resolvers: ((value: DriveShareAtPath) => void)[] = [];
      const getAtPath = vi
        .fn()
        .mockResolvedValueOnce(answerFor(true))
        .mockImplementationOnce(
          () =>
            new Promise<DriveShareAtPath>((resolve) => {
              resolvers.push(resolve);
            }),
        )
        .mockRejectedValueOnce(status(403));
      const operations = { getAtPath } as unknown as DriveShareOperations;
      const { result } = renderHook(() => useShareAtPath({ path: PATH, operations }));
      await waitFor(() => expect(result.current.data).not.toBeNull());

      void result.current.refetch();
      await act(async () => {
        await result.current.refetch();
      });
      expect(result.current.data).toBeNull();
      expect(result.current.refused).toBe(true);

      await act(async () => resolvers[0]!(answerFor(true)));
      expect(result.current.data).toBeNull();
      expect(result.current.refused).toBe(true);
    });
  });
});
