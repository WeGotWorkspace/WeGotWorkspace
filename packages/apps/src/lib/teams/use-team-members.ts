import { useCallback, useEffect, useState } from "react";
import { wgwLiveApiEnabled } from "@/lib/api/wgw/http";
import { useLivePull, type LiveRing } from "@/lib/live/use-live-pull";
import { defaultTeamMembersOperations } from "@/lib/teams/team-members-source";

/** One member of a Team as every member may read it: name and username. */
export type TeamMemberSummary = { username: string; displayName: string };

/** A cached roster: its members, and the `Team` state they were read at once the read is done. */
type CachedRoster = {
  members: Promise<TeamMemberSummary[]>;
  state?: string | null;
  /** A `Team` ring arrived while the roster was still being read. */
  ringHeard?: boolean;
};

const cache = new Map<string, CachedRoster>();
/** Teams whose last read failed and has not been retried by a ring since. */
const failedReads = new Set<string>();
/** The `Team` state of the last ring this page heard; null before the first. */
let ringState: string | null = null;
/** Moves each time a cached roster is dropped; every mounted header then reads again. */
let rosterGeneration = 0;

/**
 * The Team's members, read once per Team and kept while the `Team` push state stays the one they
 * were read at (#3227): a header shows them on every folder and document, which must not cost a
 * request each time. A read that comes back older than a ring heard meanwhile is read once more.
 */
function loadTeamMembers(teamSlug: string): Promise<TeamMemberSummary[]> {
  const hit = cache.get(teamSlug);
  if (hit) return hit.members;
  const entry: CachedRoster = { members: Promise.resolve([]) };
  const read = (retry: boolean): Promise<TeamMemberSummary[]> =>
    defaultTeamMembersOperations()
      .readRoster(teamSlug)
      .then(
        ({ members, state }) => {
          entry.state = state;
          if (retry && ringState !== null && state !== null && state !== ringState)
            return read(false);
          return members.map((member) => ({
            username: member.username,
            displayName: member.displayName,
          }));
        },
        (error: unknown) => {
          // A ring heard during this read was confirmed and will not come again: read once more.
          if (retry && entry.ringHeard) return read(false);
          throw error;
        },
      );
  entry.members = read(true);
  cache.set(teamSlug, entry);
  // A failed read is not kept: the next header tries again.
  entry.members.catch(() => {
    if (cache.get(teamSlug) === entry) {
      cache.delete(teamSlug);
      failedReads.add(teamSlug);
    }
  });
  return entry.members;
}

/**
 * Drops every cached roster read at another `Team` state than the ring's, and returns the roster
 * generation. The first ring a header hears counts too: the push stream does not replay a state
 * to a late subscriber, so it may already be a change. A roster still being read is left alone;
 * its read compares itself with the ring when it lands.
 */
function takeTeamRing({ states }: LiveRing): number {
  const state = states.Team;
  if (state === undefined) return rosterGeneration;
  ringState = state;
  let dropped = false;
  for (const [slug, entry] of cache) {
    if (entry.state !== undefined && entry.state !== state) {
      cache.delete(slug);
      dropped = true;
    } else if (entry.state === undefined) {
      entry.ringHeard = true;
    }
  }
  // A header whose read failed has no roster to drop: the next ring is its cue to try again.
  if (failedReads.size > 0) {
    failedReads.clear();
    dropped = true;
  }
  if (dropped) rosterGeneration += 1;
  return rosterGeneration;
}

/** Test-only: forget the cached rosters and the last `Team` state. */
export function resetTeamMembersCacheForTests(): void {
  cache.clear();
  failedReads.clear();
  ringState = null;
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
