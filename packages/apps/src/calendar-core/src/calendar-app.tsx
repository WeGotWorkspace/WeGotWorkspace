import { CalendarSyncNoticeContext } from "@/calendar-core/src/calendar-notice-bar";
import { useCalendarSyncNotice } from "@/calendar-core/src/use-calendar-sync-notice";
import { useCallback, useMemo, useRef, useState } from "react";
import { WorkspaceLiveAppShell } from "@/lib/live/workspace-live-app-shell";
import {
  resolveCalendarsConflictKeepLocal,
  resolveCalendarsConflictUseServer,
} from "@/lib/offline/calendars/calendars-conflict-resolution";
import { CalendarConflictDialog } from "@/calendar-core/src/calendar-conflict-dialog";
import { defaultCalendarLabels } from "@/calendar-core/src/calendar-labels";
import type { CalendarApiSource } from "@/calendar-core/src/calendar-api-source";
import { CalendarWorkspace } from "@/calendar-core/src/calendar-workspace";
import { useCalendarAPI } from "@/calendar-core/src/use-calendar-api";
import { jmapTeamAvailabilitySource } from "@/calendar-core/src/calendar-invitee-availability";
import { TeamAvailabilityProvider } from "@/calendar-core/src/use-invitee-availability";
import {
  applyPendingSyncToEngineEvents,
  useCalendarPendingSync,
} from "@/calendar-core/src/use-calendar-pending-sync";
import { useCalendarRangeLoad } from "@/calendar-core/src/use-calendar-range-load";
import { calendarInviteUidFromSearch } from "@/calendar-core/src/calendar-route-search";
import { useCalendarRouteSync } from "@/calendar-core/src/use-calendar-route-sync";
import { useConnectivity } from "@/hooks/use-connectivity";
import { useCalendarSurface } from "@/calendar-core/src/use-calendar-surface";
import { teamAvailabilitySourceFromJmap } from "@/calendar-core/src/use-team-availability";
import {
  openCalendarMeetHref,
  type CalendarMeetChannelOption,
  type CalendarMeetRequestOptions,
} from "@/lib/meetings/calendar-meet-link";
import { createWgwMeetOperations } from "@/lib/api/wgw/meet";
import { isWireDmChannel, listChatChannels } from "@/lib/api/wgw/meet-chat";

/** Event-form channel picker source: live `/chat/channels` (DMs dropped; picker keeps `#` only). */
async function listCalendarMeetChannels(
  opts?: CalendarMeetRequestOptions,
): Promise<CalendarMeetChannelOption[]> {
  const rows = await listChatChannels(opts);
  return rows
    .filter((row) => !isWireDmChannel(row))
    .map((row) => ({
      id: row.id,
      name: row.name,
      kind: row.kind === "meeting" ? ("meeting" as const) : ("channel" as const),
      guestRoomCode: row.guestRoomCode ?? null,
    }));
}

export type CalendarAppProps = {
  apiSource?: CalendarApiSource;
};

export function CalendarApp({ apiSource }: CalendarAppProps = {}) {
  const {
    initialView,
    initialPresentation,
    initialAnchor,
    initialSearchQuery,
    handleRouteStateChange,
  } = useCalendarRouteSync();
  // A notification link (`?invite=<uid>`) opens the invitations sidebar on that invitation.
  const [initialInviteUid] = useState(() =>
    typeof window === "undefined" ? null : calendarInviteUidFromSearch(window.location.search),
  );
  const [conflictQueue, setConflictQueue] = useState<string[]>([]);
  const [resolvingConflict, setResolvingConflict] = useState(false);

  const meetOperations = useMemo(() => {
    const ops = createWgwMeetOperations();
    return {
      roomStatus: ops.roomStatus,
      reserveRoom: ops.reserveRoom,
      patchRoomExpiresAt: ops.patchRoomExpiresAt,
      listChannels: listCalendarMeetChannels,
    };
  }, []);
  const workspaceOrigin = typeof window !== "undefined" ? window.location.origin : "";
  const handleJoinMeeting = useCallback((href: string) => {
    openCalendarMeetHref(href, window.location.origin);
  }, []);

  const handleSyncConflict = useCallback((eventIds: string[]) => {
    setConflictQueue((prev) => {
      const next = [...prev];
      for (const id of eventIds) {
        if (!next.includes(id)) next.push(id);
      }
      return next;
    });
  }, []);

  const {
    phase,
    error,
    retry,
    successVersion,
    bootstrapRevision,
    data,
    session,
    operations,
    offlineUsername,
    jmapClient,
    loadEventsInRange,
    refreshBootstrap,
    reloadFromCache,
  } = useCalendarAPI(apiSource, { onSyncConflict: handleSyncConflict, liveInbound: true });
  const { online } = useConnectivity();
  const teamAvailability = useMemo(
    () => (jmapClient ? jmapTeamAvailabilitySource(jmapClient) : null),
    [jmapClient],
  );
  const availabilitySource = useMemo(
    () => (jmapClient ? teamAvailabilitySourceFromJmap(jmapClient) : null),
    [jmapClient],
  );

  // The route follows the view, so its view and date are the period on screen.
  useCalendarRangeLoad({
    view: initialView,
    anchor: initialAnchor,
    loadRange: loadEventsInRange,
    enabled: phase === "ready" && online,
    onLoaded: () => {
      void reloadFromCache();
    },
  });

  const pendingEventIds = useCalendarPendingSync(offlineUsername, bootstrapRevision);
  const syncNotice = useCalendarSyncNotice({
    username: offlineUsername,
    labels: defaultCalendarLabels,
    reloadFromCache,
  });
  const eventsRef = useRef(data.events);
  eventsRef.current = data.events;

  const surface = useCalendarSurface(jmapClient, data, session.user.email, {
    operations,
    username: offlineUsername,
    onPersisted: () => {
      void refreshBootstrap();
    },
    onInboundChange: () => {
      void reloadFromCache();
    },
  });
  const syncedSurface = useMemo(
    () => ({
      ...surface,
      events: applyPendingSyncToEngineEvents(surface.events, pendingEventIds),
      syncNow: () => {
        surface.syncNow();
        void refreshBootstrap();
      },
    }),
    [surface, refreshBootstrap, pendingEventIds],
  );

  const activeConflictId = conflictQueue[0] ?? null;
  const activeConflictEvent = activeConflictId
    ? eventsRef.current.find((event) => event.id === activeConflictId)
    : undefined;
  const activeConflictTitle =
    (typeof activeConflictEvent?.title === "string" && activeConflictEvent.title.trim()) ||
    activeConflictId ||
    "";

  const dismissActiveConflict = useCallback(() => {
    setConflictQueue((prev) => prev.slice(1));
  }, []);

  const resolveActiveConflict = useCallback(
    (mode: "local" | "server") => {
      if (!activeConflictId || !offlineUsername) {
        dismissActiveConflict();
        return;
      }
      const eventId = activeConflictId;
      const username = offlineUsername;
      setResolvingConflict(true);
      void (async () => {
        try {
          if (mode === "local") {
            await resolveCalendarsConflictKeepLocal(username, eventId);
          } else {
            await resolveCalendarsConflictUseServer(username, eventId);
          }
        } catch {
          // Resolution best-effort; refresh below re-reads the latest state.
        } finally {
          setResolvingConflict(false);
          dismissActiveConflict();
          void refreshBootstrap();
        }
      })();
    },
    [activeConflictId, offlineUsername, dismissActiveConflict, refreshBootstrap],
  );

  return (
    <>
      <WorkspaceLiveAppShell
        phase={phase}
        error={error}
        retry={retry}
        errorTitle={defaultCalendarLabels.appTitle}
        successVersion={successVersion}
        render={(key) => (
          <TeamAvailabilityProvider key={key} source={teamAvailability}>
            <CalendarSyncNoticeContext.Provider value={syncNotice}>
              <CalendarWorkspace
                data={data}
                session={session}
                operations={operations}
                surface={syncedSurface}
                pendingEventIds={pendingEventIds}
                initialView={initialView}
                initialPresentation={initialPresentation}
                initialAnchor={initialAnchor}
                initialSearchQuery={initialSearchQuery}
                initialInviteUid={initialInviteUid}
                onRouteStateChange={handleRouteStateChange}
                onLogout={() => {
                  window.location.assign("/logout");
                }}
                meetOperations={meetOperations}
                workspaceOrigin={workspaceOrigin}
                onJoinMeeting={handleJoinMeeting}
                onOpenTaskInTasks={(href) => {
                  window.location.assign(href);
                }}
                availabilitySource={availabilitySource}
                calendarsLoading={phase !== "ready"}
              />
            </CalendarSyncNoticeContext.Provider>
          </TeamAvailabilityProvider>
        )}
      />
      <CalendarConflictDialog
        open={activeConflictId !== null}
        eventTitle={activeConflictTitle}
        remainingCount={Math.max(conflictQueue.length - 1, 0)}
        busy={resolvingConflict}
        labels={defaultCalendarLabels}
        onKeepLocal={() => resolveActiveConflict("local")}
        onUseServer={() => resolveActiveConflict("server")}
        onOpenChange={(open) => {
          if (!open && !resolvingConflict) dismissActiveConflict();
        }}
      />
    </>
  );
}
