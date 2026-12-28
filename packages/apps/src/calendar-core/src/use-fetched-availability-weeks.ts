import { useEffect, useMemo, useRef, useState } from "react";
import type { UtcWeekStart } from "@/lib/jmap-client/availability/availability-weeks";
import type { JmapTeamMember } from "@/lib/jmap-client/availability/types";
import {
  readAvailabilityWeeks,
  type AvailabilityWeek,
} from "@/lib/offline/calendars/availability-cache";

const weekKey = (username: string, weekStart: string) => `${username}\u0000${weekStart}`;

/**
 * Cached rows and the weeks fetched this session, one row per person and week: the later fetch
 * wins. Only the people and weeks asked for come back.
 */
export function mergeAvailabilityRows(
  cached: readonly AvailabilityWeek[],
  fetched: ReadonlyMap<string, AvailabilityWeek>,
  usernames: readonly string[],
  weekStarts: readonly UtcWeekStart[],
): AvailabilityWeek[] {
  const byKey = new Map(cached.map((row) => [weekKey(row.username, row.weekStart), row]));
  for (const username of usernames) {
    for (const weekStart of weekStarts) {
      const key = weekKey(username, weekStart);
      const session = fetched.get(key);
      const stored = byKey.get(key);
      if (session && (!stored || session.fetchedAt >= stored.fetchedAt)) byKey.set(key, session);
    }
  }
  return [...byKey.values()];
}

export type FetchedAvailabilityWeeks = {
  /**
   * Keeps the weeks of one answered call, but only for people still in `list` at the version
   * the call was made with: a late answer after a switch back to "Time only" brings no titles.
   */
  remember: (weeks: readonly AvailabilityWeek[], list: readonly JmapTeamMember[]) => void;
  /** Drops every week of these people (no longer visible to the viewer). */
  forget: (usernames: readonly string[]) => void;
  /** Drops the weeks of anyone who left the list or whose `version` changed ("Time only"). */
  keepCurrent: (list: readonly JmapTeamMember[]) => void;
  /** The cached rows with this session's fetches laid over them. */
  overlay: (
    cached: readonly AvailabilityWeek[],
    usernames: readonly string[],
    weekStarts: readonly UtcWeekStart[],
  ) => AvailabilityWeek[];
};

/**
 * The weeks this tab fetched, held in memory for the session (#2642). On a shared device the
 * availability cache is an in-memory database that a wipe can empty under an open Calendar
 * (the "Shared device" answer does), and a cache write is dropped for anyone the cached team
 * list no longer has. These weeks still paint then, and nothing reaches the disk.
 */
export function useFetchedAvailabilityWeeks(
  viewer: string | null | undefined,
): FetchedAvailabilityWeeks {
  const store = useRef<{ viewer: string | null | undefined; weeks: Map<string, AvailabilityWeek> }>(
    { viewer, weeks: new Map() },
  );
  // Another account never sees the weeks the previous one fetched.
  if (store.current.viewer !== viewer) store.current = { viewer, weeks: new Map() };

  return useMemo(() => {
    const weeks = () => store.current.weeks;
    const dropWhere = (doomed: (row: AvailabilityWeek) => boolean) => {
      for (const [key, row] of weeks()) if (doomed(row)) weeks().delete(key);
    };
    return {
      remember: (next, list) => {
        const versions = new Map(list.map((member) => [member.id, member.version]));
        for (const row of next) {
          if (versions.get(row.username) === row.version)
            weeks().set(weekKey(row.username, row.weekStart), row);
        }
      },
      forget: (usernames) => {
        if (usernames.length === 0) return;
        const gone = new Set(usernames);
        dropWhere((row) => gone.has(row.username));
      },
      keepCurrent: (list) => {
        const versions = new Map(list.map((member) => [member.id, member.version]));
        dropWhere((row) => versions.get(row.username) !== row.version);
      },
      overlay: (cached, usernames, weekStarts) =>
        mergeAvailabilityRows(cached, weeks(), usernames, weekStarts),
    };
  }, []);
}

/**
 * What paints: the cached weeks of these people, with this session's fetches laid over them.
 * Re-read on every `revision` (a fetch landed) and on a change of people or weeks.
 */
export function useAvailabilityRows(
  viewer: string | null | undefined,
  usernames: readonly string[],
  weekStarts: readonly UtcWeekStart[],
  revision: number,
): { rows: AvailabilityWeek[]; fetched: FetchedAvailabilityWeeks } {
  const fetched = useFetchedAvailabilityWeeks(viewer);
  const [rows, setRows] = useState<AvailabilityWeek[]>([]);
  const latest = useRef({ usernames, weekStarts });
  latest.current = { usernames, weekStarts };
  const key = `${usernames.join(",")}|${weekStarts.join(",")}`;

  useEffect(() => {
    if (!viewer) return;
    const { usernames: ids, weekStarts: weeks } = latest.current;
    let cancelled = false;
    void readAvailabilityWeeks(viewer, ids, weeks)
      .catch((): AvailabilityWeek[] => [])
      .then((cached) => {
        if (!cancelled) setRows(fetched.overlay(cached, ids, weeks));
      });
    return () => {
      cancelled = true;
    };
  }, [fetched, key, revision, viewer]);

  return { rows, fetched };
}
