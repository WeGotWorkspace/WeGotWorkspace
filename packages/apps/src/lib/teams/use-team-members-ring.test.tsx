import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { LiveRing } from "@/lib/live/use-live-pull";

const listMembers = vi.fn(async (slug: string) => [{ username: `${slug}-a`, displayName: "A" }]);
const pulls: Array<(ring: LiveRing) => unknown> = [];

vi.mock("@/lib/teams/team-members-source", () => ({
  defaultTeamMembersOperations: () => ({ listMembers }),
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
    listMembers.mockClear();
    pulls.length = 0;
  });

  it("reads a Team once for every header, and again once after its state moves", async () => {
    const first = renderHook(() => useTeamMembers("t1"));
    const second = renderHook(() => useTeamMembers("t1"));
    await waitFor(() =>
      expect(second.result.current).toEqual([{ username: "t1-a", displayName: "A" }]),
    );
    expect(listMembers).toHaveBeenCalledTimes(1);

    // The first ring may carry a change made after the read: it reads again, once.
    ring("1:4:10");
    ring("1:4:10");
    await waitFor(() => expect(listMembers).toHaveBeenCalledTimes(2));

    ring("1:4:11");
    await waitFor(() => expect(listMembers).toHaveBeenCalledTimes(3));
    expect(first.result.current).toEqual([{ username: "t1-a", displayName: "A" }]);
  });

  it("has nothing to read without a Team", () => {
    const { result } = renderHook(() => useTeamMembers(null));
    expect(result.current).toBeNull();
    expect(listMembers).not.toHaveBeenCalled();
  });
});
