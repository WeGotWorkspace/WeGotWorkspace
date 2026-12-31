import type { TeamMember, TeamMemberCandidate, TeamMembersOperations } from "@/lib/api/wgw/teams";
import { TEAM_CANDIDATE_MIN_QUERY } from "@/lib/teams/team-candidate-query";
import { WgwRequestError } from "@/lib/api/wgw/request-error";

type Person = Omit<TeamMember, "isTeamAdmin" | "email"> & { email: string };

/** Everyone in the mock instance; the candidates search reads from here. */
export const MOCK_TEAM_DIRECTORY: Person[] = [
  { username: "demo.user", displayName: "Demo User", email: "demo@example.test" },
  { username: "ada", displayName: "Ada Lovelace", email: "ada@example.test" },
  { username: "grace", displayName: "Grace Hopper", email: "grace@example.test" },
  { username: "katherine", displayName: "Katherine Johnson", email: "katherine@example.test" },
  { username: "margaret", displayName: "Margaret Hamilton", email: "margaret@example.test" },
  { username: "radia", displayName: "Radia Perlman", email: "radia@example.test" },
  { username: "sophie", displayName: "Sophie Wilson", email: "sophie@example.test" },
];

export type MockTeamSeed = Record<string, { members: string[]; teamAdmins: string[] }>;

/** Matches the Teams of `createSettingsAppBootstrap`; the demo user runs editorial. */
export function mockTeamSeed(): MockTeamSeed {
  return {
    editorial: {
      members: ["demo.user", "ada", "grace", "katherine", "margaret", "radia"],
      teamAdmins: ["demo.user", "grace"],
    },
    studio: { members: ["demo.user", "margaret", "radia", "sophie"], teamAdmins: ["margaret"] },
  };
}

function refused(status: number, type: string, description: string): WgwRequestError {
  return new WgwRequestError(description, status, type, description);
}

/**
 * In-memory stand-in for `Team/get`, `Team/set` and `TeamCandidate/query|get` (#3227) with the
 * server's rules and the statuses the live transport gives them: an unknown Team is 404, an
 * unknown user or a team admin who is not a member is 400, removing a member removes the role,
 * and a search needs two characters (400) and returns at most 20 people.
 */
export function createMockTeamMembersOperations(
  seed: MockTeamSeed = mockTeamSeed(),
  directory: Person[] = MOCK_TEAM_DIRECTORY,
): TeamMembersOperations {
  const teams = structuredClone(seed);
  const team = (slug: string) => {
    const found = teams[slug];
    if (!found) throw refused(404, "notFound", "Team not found.");
    return found;
  };
  const person = (username: string): Person => {
    const found = directory.find((entry) => entry.username === username);
    if (!found) throw refused(400, "invalidProperties", "User not found.");
    return found;
  };

  const listMembers = async (slug: string): Promise<TeamMember[]> => {
    const { members, teamAdmins } = team(slug);
    return directory
      .filter((entry) => members.includes(entry.username))
      .map((entry): TeamMember => ({
        ...entry,
        isTeamAdmin: teamAdmins.includes(entry.username),
      }));
  };

  return {
    listMembers,
    // The mock has no push stream: no state to compare a ring with.
    readRoster: async (slug) => ({ members: await listMembers(slug), state: null }),
    searchCandidates: async (slug, query) => {
      const { members } = team(slug);
      const needle = query.trim().toLowerCase();
      if (needle.length < TEAM_CANDIDATE_MIN_QUERY) {
        throw refused(400, "invalidArguments", "text must be at least 2 characters.");
      }
      return directory
        .filter((entry) =>
          `${entry.username}\n${entry.displayName}\n${entry.email}`.toLowerCase().includes(needle),
        )
        .slice(0, 20)
        .map((entry): TeamMemberCandidate => ({
          ...entry,
          isMember: members.includes(entry.username),
        }));
    },
    addMember: async (slug, username) => {
      const found = team(slug);
      person(username);
      if (!found.members.includes(username)) found.members.push(username);
    },
    removeMember: async (slug, username) => {
      const found = team(slug);
      found.members = found.members.filter((entry) => entry !== username);
      found.teamAdmins = found.teamAdmins.filter((entry) => entry !== username);
    },
    appointTeamAdmin: async (slug, username) => {
      const found = team(slug);
      person(username);
      if (!found.members.includes(username)) {
        throw refused(400, "invalidProperties", "Only a member of the team can be its team admin.");
      }
      if (!found.teamAdmins.includes(username)) found.teamAdmins.push(username);
    },
    dismissTeamAdmin: async (slug, username) => {
      const found = team(slug);
      found.teamAdmins = found.teamAdmins.filter((entry) => entry !== username);
    },
  };
}
