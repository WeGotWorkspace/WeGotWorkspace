import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { LiveRing } from "@/lib/live/use-live-pull";

/** The `Team` state the next read answers with. */
let serverState = "1:4:10";
const readRoster = vi.fn(async (slug: string) => ({
  members: [{ username: `${slug}-a`, displayName: "A", isTeamAdmin: false }],
  state: serverState,
}));
const pulls: Array<(ring: LiveRing) => unknown> = [];

vi.mock("@/lib/teams/team-members-source", () => ({
  defaultTeamMembersOperations: () => ({ readRoster }),
}));
vi.mock("@/lib/api/wgw/http", () => ({ wgwLiveApiEnabled: () => true }));
vi.mock("@/lib/live/use-live-pull", () => ({
  useLivePull: (name: string, pull: (ring: LiveRing) => unknown) => {
    expect(name).toBe("Teams");
    pulls.push(pull);
  },
}));

const { resetTeamMembersCacheForTests, useTeamMembers } =
  await import("@/lib/teams/use-team-members");

function ring(state: string) {
  // Every mounted header hears the ring; only the latest render's pull of each counts.
  act(() => {
    for (const pull of new Set(pulls.slice(-2))) pull({ states: { Team: state } });
  });
}

describe("useTeamMembers and the Team push type", () => {
  beforeEach(() => {
    resetTeamMembersCacheForTests();
    readRoster.mockClear();
    pulls.length = 0;
    serverState = "1:4:10";
  });

  it("reads a Team once for every header, and again once after its state moves", async () => {
    const first = renderHook(() => useTeamMembers("t1"));
    const second = renderHook(() => useTeamMembers("t1"));
    await waitFor(() =>
      expect(second.result.current).toEqual([{ username: "t1-a", displayName: "A" }]),
    );
    expect(readRoster).toHaveBeenCalledTimes(1);

    // A ring at the state the roster was read at changes nothing: no second read at boot.
    ring("1:4:10");
    ring("1:4:10");
    expect(readRoster).toHaveBeenCalledTimes(1);

    serverState = "1:4:11";
    ring("1:4:11");
    await waitFor(() => expect(readRoster).toHaveBeenCalledTimes(2));
    expect(first.result.current).toEqual([{ username: "t1-a", displayName: "A" }]);
    ring("1:4:11");
    expect(readRoster).toHaveBeenCalledTimes(2);
  });

  it("reloads on the first ring it hears when that ring is already a change", async () => {
    // The header mounts after the push stream is running: the stream does not replay the
    // current state, so the first ring this page hears is a real membership change.
    renderHook(() => useTeamMembers("t1"));
    await waitFor(() => expect(readRoster).toHaveBeenCalledTimes(1));

    serverState = "1:4:12";
    ring("1:4:12");
    await waitFor(() => expect(readRoster).toHaveBeenCalledTimes(2));
  });

  it("reads again when a ring lands while the first read is still on its way", async () => {
    let answer: (() => void) | undefined;
    readRoster.mockImplementationOnce(
      (slug: string) =>
        new Promise((resolve) => {
          // This read was answered before the change: it carries the old state.
          answer = () =>
            resolve({
              members: [{ username: `${slug}-a`, displayName: "A", isTeamAdmin: false }],
              state: "1:4:10",
            });
        }),
    );
    renderHook(() => useTeamMembers("t1"));
    await waitFor(() => expect(readRoster).toHaveBeenCalledTimes(1));

    serverState = "1:4:13";
    ring("1:4:13");
    await act(async () => answer?.());
    await waitFor(() => expect(readRoster).toHaveBeenCalledTimes(2));
  });

  it("reads again on a later ring after a reload failed", async () => {
    const { result } = renderHook(() => useTeamMembers("t1"));
    await waitFor(() => expect(result.current).not.toBeNull());

    readRoster.mockRejectedValueOnce(new Error("offline"));
    serverState = "1:4:14";
    ring("1:4:14");
    await waitFor(() => expect(readRoster).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(result.current).toBeNull());

    serverState = "1:4:15";
    ring("1:4:15");
    await waitFor(() => expect(readRoster).toHaveBeenCalledTimes(3));
    await waitFor(() => expect(result.current).toEqual([{ username: "t1-a", displayName: "A" }]));
  });

  it("reads again when a ring lands during a reload that then fails", async () => {
    const { result } = renderHook(() => useTeamMembers("t1"));
    await waitFor(() => expect(result.current).not.toBeNull());

    let fail: (() => void) | undefined;
    readRoster.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          fail = () => reject(new Error("offline"));
        }),
    );
    serverState = "1:4:14";
    ring("1:4:14");
    await waitFor(() => expect(readRoster).toHaveBeenCalledTimes(2));

    serverState = "1:4:15";
    ring("1:4:15");
    await act(async () => fail?.());
    await waitFor(() => expect(readRoster).toHaveBeenCalledTimes(3));
    await waitFor(() => expect(result.current).toEqual([{ username: "t1-a", displayName: "A" }]));
  });

  it("has nothing to read without a Team", () => {
    const { result } = renderHook(() => useTeamMembers(null));
    expect(result.current).toBeNull();
    expect(readRoster).not.toHaveBeenCalled();
  });
});
