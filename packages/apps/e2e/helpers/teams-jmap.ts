import { api } from "./live-matrix";

/**
 * Team reads and the team-admin role over JMAP (#3227), for specs that set up a Team. The
 * answers keep the status the old `/teams/*` routes gave, so a spec reads as before: 200 or 204
 * when it worked, 404 for a Team the user may not see or manage, 409 for the last team admin.
 */
const USING = ["urn:ietf:params:jmap:core", "urn:wgw:jmap:teams"];

type Invocation = [string, Record<string, unknown>, string];

export type TeamMemberRow = {
  username: string;
  displayName: string;
  email?: string;
  isTeamAdmin?: boolean;
};

async function teamsCall(user: string, name: string, args: Record<string, unknown>) {
  const res = await api(user, "POST", "/jmap", {
    using: USING,
    methodCalls: [[name, { accountId: user, ...args }, "c0"]],
  });
  if (res.status !== 200) return { status: res.status, answer: null };
  const [responseName, answer] = (res.json as { methodResponses: Invocation[] })
    .methodResponses[0]!;
  return { status: responseName === "error" ? 400 : 200, answer };
}

/** The Team's members as `user` reads them (`Team/get`), ordered by username. */
export async function teamMembers(
  user: string,
  team: string,
): Promise<{ status: number; json: { list: TeamMemberRow[] } }> {
  const { status, answer } = await teamsCall(user, "Team/get", { ids: [team] });
  const found = (
    answer?.list as { members: Record<string, Omit<TeamMemberRow, "username">> }[] | undefined
  )?.[0];
  if (status !== 200 || !found)
    return { status: status === 200 ? 404 : status, json: { list: [] } };
  const list = Object.entries(found.members)
    .map(([username, member]) => ({ username, ...member }))
    .sort((a, b) => a.username.localeCompare(b.username));
  return { status: 200, json: { list } };
}

/** Adds a member to a Team, or removes them (`Team/set`); 204 when applied. */
export async function setTeamMember(
  user: string,
  team: string,
  username: string,
  member: boolean,
): Promise<{ status: number; json: unknown }> {
  const { status, answer } = await teamsCall(user, "Team/set", {
    update: { [team]: { [`members/${username}`]: member ? {} : null } },
  });
  if (status !== 200 || !answer) return { status, json: answer };
  const refused = (answer.notUpdated as Record<string, { type: string }> | undefined)?.[team];
  return refused ? { status: 400, json: refused } : { status: 204, json: null };
}

/** Appoints or dismisses a team admin (`Team/set`); 204 when applied. */
export async function setTeamAdmin(
  user: string,
  team: string,
  username: string,
  isTeamAdmin: boolean,
): Promise<{ status: number; json: unknown }> {
  const { status, answer } = await teamsCall(user, "Team/set", {
    update: { [team]: { [`members/${username}/isTeamAdmin`]: isTeamAdmin } },
  });
  if (status !== 200 || !answer) return { status, json: answer };
  const refused = (answer.notUpdated as Record<string, { type: string }> | undefined)?.[team];
  if (!refused) return { status: 204, json: null };
  const code = refused.type === "notFound" ? 404 : refused.type === "forbidden" ? 409 : 400;
  return { status: code, json: refused };
}
