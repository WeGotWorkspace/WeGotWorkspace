import { toApiRelativePath } from "@/lib/api/wgw/wgw-jmap-client";
import { wgwFetch } from "@/lib/api/wgw/http";
import { WgwRequestError } from "@/lib/api/wgw/request-error";
import { JmapClient, JmapMethodError, JmapRequestError, JmapSetItemError } from "@/lib/jmap-client";
import { JmapTeamsClient } from "@/lib/jmap-client/teams/JmapTeamsClient";
import type { JmapTeam, JmapTeamPatch } from "@/lib/jmap-client/teams/types";
import { wakeAfterWrite } from "@/lib/live/wake/wake-after-write";

/**
 * Member management of one Team (#2278) over JMAP (#3227): `Team/get` reads the members,
 * `Team/set` adds, removes, appoints and dismisses, and `TeamCandidate/query` + `/get` search
 * the users a team admin may add. Errors carry an HTTP-like status: a Team the caller may not
 * manage is 404, like an unknown Team.
 */
export type TeamMember = {
  username: string;
  displayName: string;
  /** Only for who may manage the Team's members. */
  email?: string;
  /** Only for who may manage the Team's members. */
  isTeamAdmin?: boolean;
};

export type TeamMemberCandidate = {
  username: string;
  displayName: string;
  email: string;
  isMember: boolean;
};

/** A Team's members and the `Team` push state they were read at (null when the source has none). */
export type TeamRoster = { members: TeamMember[]; state: string | null };

export type TeamMembersOperations = {
  listMembers: (teamSlug: string) => Promise<TeamMember[]>;
  /** {@link listMembers} with the `Team` state of the read, so a later push ring can be compared. */
  readRoster: (teamSlug: string) => Promise<TeamRoster>;
  /** Users whose name, username or email contains `query` (two characters or more). */
  searchCandidates: (teamSlug: string, query: string) => Promise<TeamMemberCandidate[]>;
  addMember: (teamSlug: string, username: string) => Promise<void>;
  removeMember: (teamSlug: string, username: string) => Promise<void>;
  appointTeamAdmin: (teamSlug: string, username: string) => Promise<void>;
  dismissTeamAdmin: (teamSlug: string, username: string) => Promise<void>;
};

export { TEAM_CANDIDATE_MIN_QUERY } from "@/lib/teams/team-candidate-query";

let cachedClient: JmapClient | null = null;

/** The Teams JMAP client; the session is fetched once per page. */
export function teamsJmapClient(): JmapClient {
  cachedClient ??= new JmapClient({
    sessionUrl: "/jmap/session",
    fetch: (input, init) => wgwFetch(toApiRelativePath(input), init ?? {}),
  });
  return cachedClient;
}

/** Test-only: drop the memoized client (and its session). */
export function resetTeamsJmapClientForTests(): void {
  cachedClient = null;
}

/** HTTP-like status of a JMAP refusal, so callers classify on `status` as with REST. */
function statusOf(type: string): number {
  switch (type) {
    case "notFound":
      return 404;
    case "forbidden":
      return 409;
    case "serverUnavailable":
      return 429;
    case "serverFail":
      return 500;
    default:
      return 400;
  }
}

/** A JMAP failure as a {@link WgwRequestError}; a request that never got an answer is passed on. */
export function asTeamsError(error: unknown): unknown {
  if (error instanceof JmapSetItemError) {
    const { type, description } = error.setError;
    return new WgwRequestError(
      description ?? `Team/set failed: ${type}`,
      statusOf(type),
      type,
      description,
    );
  }
  if (error instanceof JmapMethodError) {
    const description = error.args.description;
    return new WgwRequestError(
      description ?? error.message,
      statusOf(error.errorType),
      error.errorType,
      description,
    );
  }
  if (error instanceof JmapRequestError && error.status !== undefined) {
    return new WgwRequestError(error.message, error.status, error.problemType);
  }
  return error;
}

async function withTeams<T>(run: (teams: JmapTeamsClient) => Promise<T>): Promise<T> {
  try {
    const client = teamsJmapClient();
    if (!client.isConnected) await client.connect();
    return await run(new JmapTeamsClient(client));
  } catch (error) {
    throw asTeamsError(error);
  }
}

/** One Team's members, ordered by username, as the caller may read them. */
export function teamMembersOf(team: JmapTeam): TeamMember[] {
  return Object.entries(team.members)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([username, member]) => ({ username, ...member }));
}

/** Reads one Team and the `Team` state of the read; 404 when it is unknown or the caller may not read it. */
function readTeamAt(teamSlug: string): Promise<{ team: JmapTeam; state: string }> {
  return withTeams(async (teams) => {
    const response = await teams.getTeams([teamSlug]);
    const team = response.list[0];
    if (!team) throw new WgwRequestError("Team not found.", 404, "notFound", "Team not found.");
    return { team, state: response.state };
  });
}

/** Reads one Team; 404 when it is unknown or the caller may not read it. */
export async function readTeam(teamSlug: string): Promise<JmapTeam> {
  return (await readTeamAt(teamSlug)).team;
}

async function patchTeam(teamSlug: string, patch: JmapTeamPatch): Promise<void> {
  await withTeams((teams) => teams.updateTeam(teamSlug, patch));
  // The Team's other members see the change before the bell rings (#2983).
  wakeAfterWrite([{ room: "team", teamSlug }]);
}

/** JSON Pointer segment (RFC 6901): usernames never hold `~` or `/`, but stay safe if one does. */
function member(username: string): string {
  return `members/${username.replace(/~/g, "~0").replace(/\//g, "~1")}`;
}

/**
 * Appoints (`true`) or dismisses (`false`) team admins of one Team in a single `Team/set`. The
 * organization admin's Team editor uses it after its member write; members it names must
 * already be in the Team.
 */
export async function setTeamAdmins(
  teamSlug: string,
  roles: Readonly<Record<string, boolean>>,
): Promise<void> {
  const patch: JmapTeamPatch = {};
  for (const [username, isTeamAdmin] of Object.entries(roles)) {
    patch[`${member(username)}/isTeamAdmin`] = isTeamAdmin;
  }
  if (Object.keys(patch).length > 0) await patchTeam(teamSlug, patch);
}

export function createWgwTeamMembersOperations(): TeamMembersOperations {
  return {
    listMembers: async (teamSlug) => teamMembersOf(await readTeam(teamSlug)),
    readRoster: async (teamSlug) => {
      const { team, state } = await readTeamAt(teamSlug);
      return { members: teamMembersOf(team), state };
    },
    searchCandidates: (teamSlug, query) =>
      withTeams(async (teams) =>
        (await teams.searchCandidates(teamSlug, query)).list.map(
          ({ username, displayName, email, isMember }) => ({
            username,
            displayName,
            email,
            isMember,
          }),
        ),
      ),
    addMember: (teamSlug, username) => patchTeam(teamSlug, { [member(username)]: {} }),
    removeMember: (teamSlug, username) => patchTeam(teamSlug, { [member(username)]: null }),
    appointTeamAdmin: (teamSlug, username) =>
      patchTeam(teamSlug, { [`${member(username)}/isTeamAdmin`]: true }),
    dismissTeamAdmin: (teamSlug, username) =>
      patchTeam(teamSlug, { [`${member(username)}/isTeamAdmin`]: false }),
  };
}
