import { describe, expect, it, vi } from "vitest";
import type { JmapClient } from "../core/JmapClient.js";
import { JmapMethodError, JmapSetItemError } from "../core/errors.js";
import { TEAMS_CAPABILITY, type JmapInvocation } from "../core/types.js";
import { JmapTeamsClient, TEAMS_USING } from "./JmapTeamsClient.js";

function fakeClient(answer: (calls: JmapInvocation[]) => JmapInvocation[]) {
  let id = 0;
  const request = vi.fn(async (calls: JmapInvocation[], _using?: string[]) => ({
    methodResponses: answer(calls),
    sessionState: "s",
  }));
  const call = vi.fn(async (name: string, args: Record<string, unknown>) => {
    const [[responseName, responseArgs]] = answer([[name, args, "c0"]]) as [JmapInvocation];
    if (responseName === "error") throw new JmapMethodError(name, "c0", responseArgs as never);
    return responseArgs;
  });
  const client = {
    isConnected: true,
    session: { capabilities: { [TEAMS_CAPABILITY]: {} } },
    primaryAccountId: () => "bob",
    nextCallId: () => `c${(id += 1)}`,
    request,
    call,
  } as unknown as JmapClient;
  return { client, request, call };
}

describe("JmapTeamsClient", () => {
  it("reads Teams by id with the teams capability", async () => {
    const { client, call } = fakeClient(() => [
      ["Team/get", { accountId: "bob", state: "1:4:9", list: [], notFound: ["t9"] }, "c0"],
    ]);
    const teams = new JmapTeamsClient(client);

    expect(teams.isSupported()).toBe(true);
    expect((await teams.getTeams(["t9"])).notFound).toEqual(["t9"]);
    expect(call).toHaveBeenCalledWith("Team/get", { accountId: "bob", ids: ["t9"] }, TEAMS_USING);
  });

  it("sends one update and throws the SetError of a refused one", async () => {
    const refusal = { type: "forbidden", description: "A Team needs at least one team admin." };
    const { client, call } = fakeClient(() => [
      ["Team/set", { notUpdated: { t1: refusal } }, "c0"],
    ]);
    const error = await new JmapTeamsClient(client)
      .updateTeam("t1", { "members/bob/isTeamAdmin": false })
      .catch((caught: unknown) => caught);

    expect(call).toHaveBeenCalledWith(
      "Team/set",
      { accountId: "bob", update: { t1: { "members/bob/isTeamAdmin": false } } },
      TEAMS_USING,
    );
    expect(error).toBeInstanceOf(JmapSetItemError);
    expect((error as JmapSetItemError).setError).toEqual(refusal);
  });

  it("searches with a query and a get in one request", async () => {
    const candidate = {
      id: "erin",
      username: "erin",
      displayName: "Erin",
      email: "",
      isMember: false,
    };
    const { client, request } = fakeClient((calls) => [
      ["TeamCandidate/query", { ids: ["erin"], total: 7, position: 0 }, calls[0]![2]],
      ["TeamCandidate/get", { list: [candidate], notFound: [] }, calls[1]![2]],
    ]);

    expect(await new JmapTeamsClient(client).searchCandidates("t1", "er")).toEqual({
      total: 7,
      list: [candidate],
    });
    const [calls, using] = request.mock.calls[0]!;
    expect(using).toEqual(TEAMS_USING);
    expect(calls.map(([name]) => name)).toEqual(["TeamCandidate/query", "TeamCandidate/get"]);
    expect(calls[1]![1]).toMatchObject({
      teamId: "t1",
      "#ids": { resultOf: calls[0]![2], name: "TeamCandidate/query", path: "/ids" },
    });
  });

  it("throws the query's error, not the get's broken reference", async () => {
    const { client } = fakeClient((calls) => [
      ["error", { type: "serverUnavailable", retryAfter: 30 }, calls[0]![2]],
      ["error", { type: "invalidResultReference" }, calls[1]![2]],
    ]);
    const error = await new JmapTeamsClient(client)
      .searchCandidates("t1", "er")
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(JmapMethodError);
    expect((error as JmapMethodError).errorType).toBe("serverUnavailable");
  });
});
