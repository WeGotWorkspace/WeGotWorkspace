import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import { Temporal } from "@/lib/datetime/temporal";
import type { CalendarEventsMap } from "@/lib/calendar-engine";
import type { CalendarBackdrop } from "@/lib/calendar-elements/types/TimeLine";
import type { JmapClient } from "@/lib/jmap-client";
import { useSelectedProjectTeamSlug } from "@/lib/projects/use-project-filter";
import { JmapAvailabilityClient } from "@/lib/jmap-client/availability/JmapAvailabilityClient";
import {
  mergeWeekPeriods,
  planAvailabilityCalls,
  prefetchUtcWeeks,
  utcWeeksForDates,
  type UtcWeekStart,
} from "@/lib/jmap-client/availability/availability-weeks";
import type {
  JmapBusyPeriod,
  JmapTeamMember,
  JmapTeamMemberGetAvailabilityArgs,
  JmapTeamMemberGetAvailabilityResponse,
  JmapTeamMemberGetResponse,
} from "@/lib/jmap-client/availability/types";
import {
  availabilityWeeksFromResponse,
  dropAvailabilityFor,
  evictAvailabilityWeeks,
  readCachedTeamMembers,
  writeAvailabilityWeeks,
  writeCachedTeamMembers,
  type AvailabilityWeek,
  type CachedTeamMembers,
} from "@/lib/offline/calendars/availability-cache";
import { viewDateRange } from "@/calendar-core/src/calendar-event-model";
import type { CalendarViewId } from "@/lib/models/calendar-types";
import {
  buildAvailabilityOffHours,
  buildAvailabilityOverlayEvents,
  resolveAvailabilityColors,
  type AvailabilityColors,
} from "@/calendar-core/src/calendar-availability-overlay";
import { defaultCalendarLabels } from "@/calendar-core/src/calendar-labels";
import { useCalendarSectionCollapsed } from "@/calendar-core/src/use-calendar-section-collapsed";
import { withIds } from "@/sidebar-section/src/section-toggle-all";
import type { TeamAvailabilityCoverage } from "@/calendar-core/src/calendar-availability-notice";
import { calendarViewPrefs } from "@/calendar-core/src/calendar-view-prefs";
import { defaultJmapPushHub } from "@/lib/api/wgw/jmap-push";
import type { JmapPushHubLike } from "@/lib/api/wgw/use-jmap-state-change";
import {
  TEAM_AVAILABILITY_IDLE_GAP_MS,
  TEAM_AVAILABILITY_TICK_MS,
  useTeamAvailabilityRefresh,
} from "@/calendar-core/src/use-team-availability-refresh";
import { useAvailabilityRows } from "@/calendar-core/src/use-fetched-availability-weeks";

/** Re-exported: the refresh rules live in `use-team-availability-refresh.ts`. */
export { TEAM_AVAILABILITY_IDLE_GAP_MS, TEAM_AVAILABILITY_TICK_MS };

/** `TeamMember/get` and `TeamMember/getAvailability`; null members = server lacks the capability. */
export type TeamAvailabilitySource = {
  getTeamMembers: () => Promise<JmapTeamMemberGetResponse | null>;
  getAvailability: (
    args: JmapTeamMemberGetAvailabilityArgs,
  ) => Promise<JmapTeamMemberGetAvailabilityResponse>;
  /**
   * True once the server says it rings `TeamAvailability` (the session's availability capability).
   * Missing or false: an older server, so the backup timer keeps running even while push is healthy.
   */
  pushServed?: () => boolean;
  /** True once a connected session was read, so `pushServed` is an answer. Missing: always. */
  pushKnown?: () => boolean;
};

export function teamAvailabilitySourceFromJmap(client: JmapClient): TeamAvailabilitySource {
  const availability = new JmapAvailabilityClient(client);
  const ready = async () => {
    if (!client.isConnected) await client.connect();
    return availability.isSupported();
  };
  return {
    getTeamMembers: async () => ((await ready()) ? availability.getTeamMembers() : null),
    getAvailability: async (args) => {
      await ready();
      return availability.getAvailability(args);
    },
    pushServed: () => availability.servesPushType(),
    pushKnown: () => client.isConnected,
  };
}

/** Story/test fixture: no Dexie, no network. */
export type TeamAvailabilityPreset = {
  members: JmapTeamMember[];
  weeks: AvailabilityWeek[];
  /** Ticked usernames (instead of the device prefs). */
  shownIds?: string[];
  /** Paint as if offline (the offline notice story). */
  offline?: boolean;
};

export type UseTeamAvailabilityArgs = {
  source?: TeamAvailabilitySource | null;
  /** Offline account (the signed-in username); no viewer = nothing cached. */
  viewer?: string | null;
  view: CalendarViewId;
  anchor: string;
  weekStart?: number;
  online: boolean;
  preset?: TeamAvailabilityPreset | null;
  now?: () => number;
  /** Backup poll interval and minimum gap between pulls after a ring. */
  tickMs?: number;
  /** The browser's push hub; null leaves only the timer. */
  pushHub?: JmapPushHubLike | null;
  /** Title of untitled busy blocks. */
  busyLabel?: string;
  /** Overrides the Team of the selected Project filter (#818); null lists everyone. */
  teamSlug?: string | null;
};

export type TeamAvailabilityState = {
  /** The connection state the section and notice go by. */
  online: boolean;
  /** Own row first (when the caller shares), then teammates by name. Null until known. */
  members: JmapTeamMember[] | null;
  shownIds: ReadonlySet<string>;
  toggleShown: (id: string) => void;
  /** Ticks or unticks several rows at once (the section's show/hide-all dot). */
  setShown: (ids: readonly string[], shown: boolean) => void;
  collapsed: boolean;
  toggleCollapsed: () => void;
  /** Teammates whose weeks in view came back `complete: false`. */
  incompleteIds: ReadonlySet<string>;
  periodsByUser: ReadonlyMap<string, JmapBusyPeriod[]>;
  /** One distinct colour per listed person (ticked or not), for rows, blocks and popovers. */
  colors: AvailabilityColors;
  overlayEvents: CalendarEventsMap;
  /** Shown teammates' off-hours, shaded behind the day/week grid. */
  offHours: CalendarBackdrop[];
  /** The two overlays as `CalendarSurface` props. */
  surface: { availabilityBlocks: CalendarEventsMap; availabilityOffHours: CalendarBackdrop[] };
  coverage: TeamAvailabilityCoverage;
};

/** The UTC weeks a view needs, for a viewer in any time zone. */
export function visibleAvailabilityWeeks(
  view: CalendarViewId,
  anchor: string,
  weekStart = 1,
): UtcWeekStart[] {
  try {
    const { start, end } = viewDateRange(view, anchor, weekStart);
    return utcWeeksForDates(start, end);
  } catch {
    return [];
  }
}

/**
 * Narrows the people to one Team (the selected Project's Team): you, and everyone whose
 * shared Teams include it. A cached list from before the server sent `teamSlugs` stays whole.
 */
export function membersOfTeam(
  list: readonly JmapTeamMember[],
  teamSlug: string | null | undefined,
): JmapTeamMember[] {
  if (!teamSlug) return [...list];
  return list.filter(
    (member) =>
      member.isSelf || member.teamSlugs === undefined || member.teamSlugs.includes(teamSlug),
  );
}

export function orderTeamMembers(list: readonly JmapTeamMember[]): JmapTeamMember[] {
  return [...list].sort(
    (left, right) =>
      Number(right.isSelf) - Number(left.isSelf) ||
      left.name.localeCompare(right.name, undefined, { sensitivity: "base" }),
  );
}

function readShownIds(): Set<string> {
  return new Set(calendarViewPrefs.read()?.shownAvailabilityIds ?? []);
}

function summarize(
  rows: readonly AvailabilityWeek[],
  shown: readonly string[],
  weeks: readonly UtcWeekStart[],
) {
  const byUser = new Map<string, AvailabilityWeek[]>();
  for (const row of rows) byUser.set(row.username, [...(byUser.get(row.username) ?? []), row]);
  const periodsByUser = new Map<string, JmapBusyPeriod[]>();
  const incompleteIds = new Set<string>();
  let oldestFetchedAt: number | null = null;
  let uncachedWeeks = false;
  for (const id of shown) {
    const personRows = byUser.get(id) ?? [];
    periodsByUser.set(id, mergeWeekPeriods(personRows));
    if (personRows.some((row) => !row.complete)) incompleteIds.add(id);
    if (personRows.length < weeks.length) uncachedWeeks = true;
    for (const row of personRows) {
      if (oldestFetchedAt === null || row.fetchedAt < oldestFetchedAt) {
        oldestFetchedAt = row.fetchedAt;
      }
    }
  }
  return { periodsByUser, incompleteIds, coverage: { oldestFetchedAt, uncachedWeeks } };
}

/** Ticked rows and the folded state, stored per device in the calendar view prefs. */
function useTeamAvailabilityPrefs(presetShownIds: readonly string[] | undefined) {
  const [shownIds, setShownIds] = useState<ReadonlySet<string>>(() =>
    presetShownIds ? new Set(presetShownIds) : readShownIds(),
  );
  const { collapsed, toggleCollapsed } = useCalendarSectionCollapsed("availabilityCollapsed");
  const updateShown = useCallback((change: (current: ReadonlySet<string>) => Set<string>) => {
    setShownIds((current) => {
      const next = change(current);
      calendarViewPrefs.patch({ shownAvailabilityIds: [...next] });
      return next;
    });
  }, []);
  const toggleShown = useCallback(
    (id: string) => updateShown((current) => withIds(current, [id], !current.has(id))),
    [updateShown],
  );
  const setShown = useCallback(
    (ids: readonly string[], shown: boolean) =>
      updateShown((current) => withIds(current, ids, shown)),
    [updateShown],
  );
  return { shownIds, toggleShown, setShown, collapsed, toggleCollapsed };
}

/** Paints the cached team list first, unless a fresher one arrived. */
function useCachedTeamMembers(
  viewer: string | null | undefined,
  membersRef: { current: CachedTeamMembers | null },
  applyMembers: (next: CachedTeamMembers) => void,
) {
  useEffect(() => {
    if (!viewer) return;
    let cancelled = false;
    void readCachedTeamMembers(viewer)
      .then((cached) => {
        if (!cancelled && cached && !membersRef.current) applyMembers(cached);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [applyMembers, membersRef, viewer]);
}

/** The grid overlays for `CalendarSurface`: shown teammates' busy blocks and off-hours. */
function useAvailabilityOverlays(
  periodsByUser: ReadonlyMap<string, readonly JmapBusyPeriod[]>,
  busyLabel: string,
  colors: AvailabilityColors,
  shown: {
    memberList: readonly JmapTeamMember[] | null;
    shownList: readonly string[];
    visibleWeeks: readonly UtcWeekStart[];
  },
) {
  const { memberList, shownList, visibleWeeks } = shown;
  const overlayEvents = useMemo(
    () => buildAvailabilityOverlayEvents(periodsByUser, busyLabel, colors),
    [busyLabel, colors, periodsByUser],
  );
  const offHours = useMemo(
    () => buildAvailabilityOffHours(memberList, shownList, visibleWeeks, colors),
    [colors, memberList, shownList, visibleWeeks],
  );
  const surface = useMemo(
    () => ({ availabilityBlocks: overlayEvents, availabilityOffHours: offHours }),
    [offHours, overlayEvents],
  );
  return { overlayEvents, offHours, surface };
}

/** What paints: the busy periods of the ticked rows in view, their colours, and the grid overlays. */
function useAvailabilityPainting({
  preset,
  rows,
  memberList,
  shownList,
  visibleWeeks,
  busyLabel,
}: {
  preset: TeamAvailabilityPreset | null;
  rows: readonly AvailabilityWeek[];
  memberList: JmapTeamMember[] | null;
  shownList: readonly string[];
  visibleWeeks: readonly UtcWeekStart[];
  busyLabel: string;
}) {
  const summary = useMemo(() => {
    const weekSet = new Set(visibleWeeks);
    const shownSet = new Set(shownList);
    const painted = (preset ? preset.weeks : rows).filter(
      (row) => weekSet.has(row.weekStart) && shownSet.has(row.username),
    );
    return summarize(painted, shownList, visibleWeeks);
  }, [preset, rows, shownList, visibleWeeks]);
  const colors = useMemo(
    () => resolveAvailabilityColors((memberList ?? []).map((member) => member.id)),
    [memberList],
  );
  const { overlayEvents, offHours, surface } = useAvailabilityOverlays(
    summary.periodsByUser,
    busyLabel,
    colors,
    { memberList, shownList, visibleWeeks },
  );
  const orderedMembers = useMemo(
    () => (memberList ? orderTeamMembers(memberList) : null),
    [memberList],
  );
  return { summary, colors, overlayEvents, offHours, surface, orderedMembers };
}

/**
 * Team availability for the Calendar sidebar and grid (#1910). Only ticked
 * teammates are fetched: the weeks in view at once on every range change,
 * and on every ring of the `TeamAvailability` doorbell (at most one pull per gap, coalesced)
 * the `TeamMember/get` state, the weeks in view and the prefetch window (current week + 4).
 * The 60-second timer is only the backup poll while push is unhealthy, or while the server
 * does not ring the type. Everything fetched goes through the per-week Dexie cache, which is
 * also what paints, online and offline; this session's fetches paint over it, so a cache that
 * is wiped or holds nothing (a shared device, #2642) still shows them.
 */
export function useTeamAvailability({
  source,
  viewer,
  view,
  anchor,
  weekStart = 1,
  online,
  preset,
  now = Date.now,
  tickMs = TEAM_AVAILABILITY_TICK_MS,
  pushHub = defaultJmapPushHub(),
  busyLabel = defaultCalendarLabels.teamAvailabilityBusy,
  teamSlug: teamSlugOverride,
}: UseTeamAvailabilityArgs): TeamAvailabilityState {
  // Only the people of the selected Project's Team (#818); everyone without a Project filter.
  const filterTeamSlug = useSelectedProjectTeamSlug();
  const teamSlug = teamSlugOverride === undefined ? filterTeamSlug : teamSlugOverride;
  const presetMode = preset != null;
  const live = !presetMode && Boolean(source) && Boolean(viewer);
  const [members, setMembers] = useState<CachedTeamMembers | null>(null);
  const membersRef = useRef<CachedTeamMembers | null>(null);
  /** The list just fetched while its cache write is in flight; `remember` judges answers by it. */
  const incomingListRef = useRef<JmapTeamMember[] | null>(null);
  const [revision, bumpRevision] = useReducer((value: number) => value + 1, 0);
  const { shownIds, toggleShown, setShown, collapsed, toggleCollapsed } = useTeamAvailabilityPrefs(
    preset?.shownIds,
  );
  const nowRef = useRef(now);
  nowRef.current = now;

  const visibleWeeks = useMemo(
    () => visibleAvailabilityWeeks(view, anchor, weekStart),
    [view, anchor, weekStart],
  );
  const visibleKey = visibleWeeks.join(",");
  const allMembers = presetMode ? preset.members : (members?.list ?? null);
  const memberList = useMemo(
    () => (allMembers ? membersOfTeam(allMembers, teamSlug) : null),
    [allMembers, teamSlug],
  );
  const shownList = useMemo(
    () => (memberList ?? []).filter((member) => shownIds.has(member.id)).map((m) => m.id),
    [memberList, shownIds],
  );
  const shownKey = shownList.join(",");
  const { rows, fetched } = useAvailabilityRows(
    presetMode ? null : viewer,
    shownList,
    visibleWeeks,
    revision,
  );

  const latest = useRef({ shownList, visibleWeeks, shownIds });
  latest.current = { shownList, visibleWeeks, shownIds };
  /** `${visibleKey}|${shownKey}` last fetched, so the tick and a range change do not repeat. */
  const fetchedKeyRef = useRef("");

  const applyMembers = useCallback((next: CachedTeamMembers) => {
    membersRef.current = next;
    setMembers(next);
  }, []);

  useCachedTeamMembers(presetMode ? null : viewer, membersRef, applyMembers);

  const refreshMembers = useCallback(async (): Promise<CachedTeamMembers | null> => {
    if (!source || !viewer) return null;
    const response = await source.getTeamMembers();
    if (!response) return null;
    const next = { state: response.state, list: response.list };
    if (membersRef.current?.state !== next.state) {
      // Drops the weeks of anyone whose version changed or who left.
      // `membersRef.current.state` stays put until the write succeeds, so a failed write retries.
      incomingListRef.current = next.list;
      fetched.keepCurrent(next.list);
      await writeCachedTeamMembers(viewer, next);
      applyMembers(next);
      incomingListRef.current = null;
      // An answer at the old version that landed during the write is gone before the paint.
      fetched.keepCurrent(next.list);
      bumpRevision();
    }
    return next;
  }, [applyMembers, fetched, source, viewer]);

  const fetchWeeks = useCallback(
    async (ids: readonly string[], weeks: readonly UtcWeekStart[], list: JmapTeamMember[]) => {
      if (!source || !viewer) return;
      const versions = new Map(list.map((member) => [member.id, member.version]));
      const plans = planAvailabilityCalls(
        ids.filter((id) => versions.has(id)),
        weeks,
      );
      await Promise.all(
        plans.map(async (plan) => {
          const response = await source.getAvailability({
            ids: plan.ids,
            utcStart: plan.utcStart,
            utcEnd: plan.utcEnd,
          });
          const answered = availabilityWeeksFromResponse(
            plan,
            response,
            versions,
            nowRef.current(),
          );
          fetched.remember(answered, incomingListRef.current ?? membersRef.current?.list ?? []);
          fetched.forget(response.notFound);
          // The cache is best effort: the weeks above paint even when it keeps nothing.
          await writeAvailabilityWeeks(viewer, answered).catch(() => 0);
          await dropAvailabilityFor(viewer, response.notFound).catch(() => undefined);
        }),
      );
      if (plans.length > 0) bumpRevision();
    },
    [fetched, source, viewer],
  );

  /** True when the pull worked (or had nothing to do); false keeps a doorbell ring pending. */
  const tick = useCallback(async (): Promise<boolean> => {
    if (!viewer) return true;
    try {
      const current = await refreshMembers();
      if (!current) return true;
      // From the list just fetched: state set above may not have rendered yet.
      const { visibleWeeks: weeks, shownIds: shown } = latest.current;
      const ids = current.list.filter((member) => shown.has(member.id)).map((m) => m.id);
      const prefetch = prefetchUtcWeeks(Temporal.Instant.fromEpochMilliseconds(nowRef.current()));
      fetchedKeyRef.current = `${weeks.join(",")}|${ids.join(",")}`;
      await fetchWeeks(ids, [...weeks, ...prefetch], current.list);
      await evictAvailabilityWeeks(viewer, { now: nowRef.current(), keepWeeks: prefetch });
      return true;
    } catch {
      // Offline or refused: the cache keeps painting; the next ring or backup poll retries.
      return false;
    }
  }, [fetchWeeks, refreshMembers, viewer]);

  useTeamAvailabilityRefresh({
    live: live && online,
    ticked: shownList.length > 0,
    pull: tick,
    source,
    tickMs,
    pushHub,
  });

  const membersKnown = members !== null;
  useEffect(() => {
    if (!live || !online || !membersKnown || shownKey === "") return;
    const key = `${visibleKey}|${shownKey}`;
    if (fetchedKeyRef.current === key) return;
    fetchedKeyRef.current = key;
    const list = membersRef.current?.list ?? [];
    void fetchWeeks(latest.current.shownList, latest.current.visibleWeeks, list).catch(() => {
      fetchedKeyRef.current = "";
    });
  }, [fetchWeeks, live, membersKnown, online, shownKey, visibleKey]);

  const { summary, colors, overlayEvents, offHours, surface, orderedMembers } =
    useAvailabilityPainting({
      preset: presetMode ? preset : null,
      rows,
      memberList,
      shownList,
      visibleWeeks,
      busyLabel,
    });

  const effectiveOnline = presetMode && preset.offline ? false : online;
  return useMemo(
    () => ({
      online: effectiveOnline,
      members: orderedMembers,
      shownIds,
      toggleShown,
      setShown,
      collapsed,
      toggleCollapsed,
      incompleteIds: summary.incompleteIds,
      periodsByUser: summary.periodsByUser,
      colors,
      overlayEvents,
      offHours,
      surface,
      coverage: summary.coverage,
    }),
    [
      collapsed,
      colors,
      effectiveOnline,
      offHours,
      orderedMembers,
      overlayEvents,
      setShown,
      shownIds,
      summary,
      surface,
      toggleCollapsed,
      toggleShown,
    ],
  );
}
