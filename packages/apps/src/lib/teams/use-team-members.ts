import { useCallback, useEffect, useState } from "react";
import { wgwLiveApiEnabled } from "@/lib/api/wgw/http";
import { useLivePull, type LiveRing } from "@/lib/live/use-live-pull";
import { defaultTeamMembersOperations } from "@/lib/teams/team-members-source";

/** One member of a Team as every member may read it: name and username. */
export type TeamMemberSummary = { username: string; displayName: string };

const cache = new Map<string, Promise<TeamMemberSummary[]>>();
/** The `Team` state of the last ring this page took in; null before the first. */
let seenTeamState: string | null = null;
/** Moves each time the cached rosters are dropped; every mounted header then reads again. */
let rosterGeneration = 0;

/**
 * The Team's members, read once per Team and kept until the `Team` push type rings (#3227):
 * a header shows them on every folder and document, which must not cost a request each time.
 */
function loadTeamMembers(teamSlug: string): Promise<TeamMemberSummary[]> {
  const hit = cache.get(teamSlug);
  if (hit) return hit;
  const members = defaultTeamMembersOperations()
    .listMembers(teamSlug)
    .then((list) =>
      list.map((member) => ({ username: member.username, displayName: member.displayName })),
    );
  cache.set(teamSlug, members);
  // A failed read is not kept: the next header tries again.
  members.catch(() => cache.delete(teamSlug));
  return members;
}

/**
 * Drops the cached rosters when the `Team` state moved, and returns the roster generation. The
 * first ring drops them too: the hub does not replay state, so it may carry a change made after
 * the roster was read, and the read does not return the state it was taken at.
 */
function takeTeamRing({ states }: LiveRing): number {
  const state = states.Team;
  if (state === undefined || state === seenTeamState) return rosterGeneration;
  seenTeamState = state;
  cache.clear();
  rosterGeneration += 1;
  return rosterGeneration;
}

/** Test-only: forget the cached rosters and the last `Team` state. */
export function resetTeamMembersCacheForTests(): void {
  cache.clear();
  seenTeamState = null;
  rosterGeneration = 0;
}

/**
 * Members of `teamSlug`. Null when there is no Team (a Personal place), while the list loads
 * and when the read failed: callers that filter by Team then keep everything. A change to the
 * Team's members reloads it.
 */
export function useTeamMembers(teamSlug: string | null | undefined): TeamMemberSummary[] | null {
  const [state, setState] = useState<{
    slug: string;
    members: TeamMemberSummary[] | null;
  } | null>(null);
  const [generation, setGeneration] = useState(rosterGeneration);
  // Every header reloads after a change; the first one fills the cache for the others.
  const onRing = useCallback((ring: LiveRing) => setGeneration(takeTeamRing(ring)), []);
  useLivePull("Teams", onRing, { enabled: Boolean(teamSlug) && wgwLiveApiEnabled() });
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
  }, [teamSlug, generation]);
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
