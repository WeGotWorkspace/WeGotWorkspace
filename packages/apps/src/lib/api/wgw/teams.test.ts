import { beforeEach, describe, expect, it, vi } from "vitest";
import { JmapClient, JmapMethodError, JmapSetItemError } from "@/lib/jmap-client";
import { JmapTeamsClient } from "@/lib/jmap-client/teams/JmapTeamsClient";
import { WgwRequestError } from "@/lib/api/wgw/request-error";

const wakeAfterWrite = vi.fn();
vi.mock("@/lib/live/wake/wake-after-write", () => ({
  wakeAfterWrite: (...args: unknown[]) => wakeAfterWrite(...args),
}));

const { createWgwTeamMembersOperations, resetTeamsJmapClientForTests, teamMembersOf } =
  await import("@/lib/api/wgw/teams");

describe("Team member operations over JMAP", () => {
  beforeEach(() => {
    resetTeamsJmapClientForTests();
    wakeAfterWrite.mockClear();
    vi.restoreAllMocks();
    vi.spyOn(JmapClient.prototype, "connect").mockResolvedValue({} as never);
    vi.spyOn(JmapClient.prototype, "isConnected", "get").mockReturnValue(true);
    vi.spyOn(JmapTeamsClient.prototype, "accountId").mockReturnValue("bob");
  });

  it("lists the members of one Team, ordered, from Team/get", async () => {
    vi.spyOn(JmapTeamsClient.prototype, "getTeams").mockResolvedValue({
      accountId: "bob",
      state: "1:4:1",
      notFound: [],
      list: [
        {
          id: "t1",
          name: "T1",
          myRights: { mayManageMembers: true },
          members: {
            dave: { displayName: "Dave", email: "d@x", isTeamAdmin: false },
            bob: { displayName: "Bob", email: "b@x", isTeamAdmin: true },
          },
        },
      ],
    });
    expect(await createWgwTeamMembersOperations().listMembers("t1")).toEqual([
      { username: "bob", displayName: "Bob", email: "b@x", isTeamAdmin: true },
      { username: "dave", displayName: "Dave", email: "d@x", isTeamAdmin: false },
    ]);
  });

  it("answers an unreadable Team with 404", async () => {
    vi.spyOn(JmapTeamsClient.prototype, "getTeams").mockResolvedValue({
      accountId: "bob",
      state: "0:",
      list: [],
      notFound: ["t9"],
    });
    const error = await createWgwTeamMembersOperations()
      .listMembers("t9")
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(WgwRequestError);
    expect((error as WgwRequestError).status).toBe(404);
  });

  it("sends each change as one patch and wakes the Team room", async () => {
    const update = vi.spyOn(JmapTeamsClient.prototype, "updateTeam").mockResolvedValue();
    const ops = createWgwTeamMembersOperations();
    await ops.addMember("t1", "erin");
    await ops.removeMember("t1", "erin");
    await ops.appointTeamAdmin("t1", "dave");
    await ops.dismissTeamAdmin("t1", "dave");

    expect(update.mock.calls.map(([team, patch]) => [team, patch])).toEqual([
      ["t1", { "members/erin": {} }],
      ["t1", { "members/erin": null }],
      ["t1", { "members/dave/isTeamAdmin": true }],
      ["t1", { "members/dave/isTeamAdmin": false }],
    ]);
    expect(wakeAfterWrite).toHaveBeenCalledTimes(4);
    expect(wakeAfterWrite).toHaveBeenCalledWith([{ room: "team", teamSlug: "t1" }]);
  });

  it("gives refusals a status and keeps the server's words", async () => {
    vi.spyOn(JmapTeamsClient.prototype, "updateTeam").mockRejectedValue(
      new JmapSetItemError("update", "t1", {
        type: "forbidden",
        description: "A Team needs at least one team admin.",
      }),
    );
    const refused = await createWgwTeamMembersOperations()
      .dismissTeamAdmin("t1", "bob")
      .catch((e: unknown) => e);
    expect(refused).toMatchObject({
      status: 409,
      code: "forbidden",
      message: "A Team needs at least one team admin.",
    });
    expect(wakeAfterWrite).not.toHaveBeenCalled();

    vi.spyOn(JmapTeamsClient.prototype, "searchCandidates").mockRejectedValue(
      new JmapMethodError("TeamCandidate/query", "c1", {
        type: "serverUnavailable",
        description: "Too many searches.",
      }),
    );
    const limited = await createWgwTeamMembersOperations()
      .searchCandidates("t1", "er")
      .catch((e: unknown) => e);
    expect(limited).toMatchObject({ status: 429, code: "serverUnavailable" });
  });

  it("orders members by username", () => {
    const team = {
      id: "t",
      name: "T",
      myRights: { mayManageMembers: false },
      members: { b: { displayName: "B" }, a: { displayName: "A" } },
    };
    expect(teamMembersOf(team).map((m) => m.username)).toEqual(["a", "b"]);
  });
});
