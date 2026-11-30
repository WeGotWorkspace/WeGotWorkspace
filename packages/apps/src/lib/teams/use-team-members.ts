import { useEffect, useState } from "react";
import { defaultTeamMembersOperations } from "@/lib/teams/team-members-source";

/** One member of a Team as every member may read it: name and username. */
export type TeamMemberSummary = { username: string; displayName: string };

const MAX_AGE_MS = 5 * 60_000;
const cache = new Map<string, { at: number; members: Promise<TeamMemberSummary[]> }>();

/**
 * The Team's members, read once per Team and kept for a few minutes: a header shows
 * them on every folder and document, which must not cost a request each time.
 */
function loadTeamMembers(teamSlug: string): Promise<TeamMemberSummary[]> {
  const hit = cache.get(teamSlug);
  if (hit && Date.now() - hit.at < MAX_AGE_MS) return hit.members;
  const members = defaultTeamMembersOperations()
    .listMembers(teamSlug)
    .then((list) =>
      list.map((member) => ({ username: member.username, displayName: member.displayName })),
    );
  cache.set(teamSlug, { at: Date.now(), members });
  // A failed read is not kept: the next header tries again.
  members.catch(() => cache.delete(teamSlug));
  return members;
}

/**
 * Members of `teamSlug`. Null when there is no Team (a Personal place), while the list loads
 * and when the read failed: callers that filter by Team then keep everything.
 */
export function useTeamMembers(teamSlug: string | null | undefined): TeamMemberSummary[] | null {
  const [state, setState] = useState<{
    slug: string;
    members: TeamMemberSummary[] | null;
  } | null>(null);
  useEffect(() => {
    if (!teamSlug) return;
    let active = true;
    loadTeamMembers(teamSlug).then(
      (members) => {
        if (active) setState({ slug: teamSlug, members });
      },
      () => {
        if (active) setState({ slug: teamSlug, members: null });
      },
    );
    return () => {
      active = false;
    };
  }, [teamSlug]);
  return teamSlug && state?.slug === teamSlug ? state.members : null;
}

/**
 * The Team slug of a Drive path: API (`groups/research/Plan.md`) or UI
 * (`Groups/research/Research Project`). Null for a Personal path.
 */
export function teamSlugFromPath(apiPath: string | null | undefined): string | null {
  const match = /^\/?groups\/([^/]+)/i.exec(apiPath ?? "");
  if (!match) return null;
  try {
    return decodeURIComponent(match[1]!);
  } catch {
    // A malformed escape in a typed link: not a Team path.
    return null;
  }
}
