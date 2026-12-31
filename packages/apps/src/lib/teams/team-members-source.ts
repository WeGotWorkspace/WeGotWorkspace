import {
  createWorkspaceSource,
  mocksInBuild,
  mocksNotInBuild,
} from "@/lib/api/create-workspace-source";
import { createMockTeamMembersOperations } from "@/lib/api/mock/team-members";
import { wgwLiveApiEnabled } from "@/lib/api/wgw/http";
import type { TeamMembersOperations } from "@/lib/api/wgw/teams";

let mockOperations: TeamMembersOperations | null = null;
let liveOperations: Promise<TeamMembersOperations> | null = null;

/**
 * The live operations, loaded on first use: every Drive, Docs and Meet header reads a roster, so
 * this module is in the entry chunk, and the JMAP Teams client it would pull in is not needed
 * before the first read.
 */
function createLazyLiveOperations(): TeamMembersOperations {
  const live = () =>
    (liveOperations ??= import("@/lib/api/wgw/teams").then((teams) =>
      teams.createWgwTeamMembersOperations(),
    ));
  return {
    listMembers: async (...args) => (await live()).listMembers(...args),
    readRoster: async (...args) => (await live()).readRoster(...args),
    searchCandidates: async (...args) => (await live()).searchCandidates(...args),
    addMember: async (...args) => (await live()).addMember(...args),
    removeMember: async (...args) => (await live()).removeMember(...args),
    appointTeamAdmin: async (...args) => (await live()).appointTeamAdmin(...args),
    dismissTeamAdmin: async (...args) => (await live()).dismissTeamAdmin(...args),
  };
}

/** Live JMAP with an API; one in-memory mock per page otherwise, so a change survives reopening. */
export function defaultTeamMembersOperations(): TeamMembersOperations {
  return createWorkspaceSource<TeamMembersOperations>({
    isLive: wgwLiveApiEnabled(),
    createLiveSource: createLazyLiveOperations,
    createMockSource: mocksInBuild
      ? () => (mockOperations ??= createMockTeamMembersOperations())
      : mocksNotInBuild,
  });
}
