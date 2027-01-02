import { describe, expect, it, vi } from "vitest";

const created = vi.fn();
const readRoster = vi.fn(async (slug: string) => ({ members: [], state: `${slug}:1` }));
const addMember = vi.fn(async () => {});

vi.mock("@/lib/api/wgw/http", () => ({ wgwLiveApiEnabled: () => true }));
vi.mock("@/lib/api/wgw/teams", () => ({
  createWgwTeamMembersOperations: () => {
    created();
    return { readRoster, addMember };
  },
}));

const { defaultTeamMembersOperations } = await import("@/lib/teams/team-members-source");

describe("defaultTeamMembersOperations with a live API", () => {
  it("loads the JMAP Teams client on first use, once, and passes each call through", async () => {
    const operations = defaultTeamMembersOperations();
    expect(created).not.toHaveBeenCalled();

    await expect(operations.readRoster("t1")).resolves.toEqual({ members: [], state: "t1:1" });
    await defaultTeamMembersOperations().addMember("t1", "erin");

    expect(created).toHaveBeenCalledTimes(1);
    expect(readRoster).toHaveBeenCalledWith("t1");
    expect(addMember).toHaveBeenCalledWith("t1", "erin");
  });
});
