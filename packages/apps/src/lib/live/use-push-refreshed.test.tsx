import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

let ticks: (() => void) | null = null;
vi.mock("@/lib/live/use-push-backup-poll", () => ({
  useIntervalPollTarget: (tick: (() => void) | null) => {
    ticks = tick;
    return null;
  },
  usePushBackupPoll: () => undefined,
}));
vi.mock("@/lib/api/wgw/use-jmap-state-change", () => ({ useJmapStateChange: () => undefined }));

import { usePushRefreshed } from "@/lib/live/use-push-refreshed";

describe("usePushRefreshed", () => {
  it("tells the load whether it is a backup-poll tick", async () => {
    const load = vi.fn(async (_ctx: { backup: boolean }) => 1);
    renderHook(() => usePushRefreshed(load, ["X"]));
    await act(async () => {});
    expect(load).toHaveBeenLastCalledWith({ backup: false });
    await act(async () => {
      ticks?.();
    });
    expect(load).toHaveBeenLastCalledWith({ backup: true });
  });
});
