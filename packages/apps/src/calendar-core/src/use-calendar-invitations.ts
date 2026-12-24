import { useCallback, useEffect, useRef, useState } from "react";
import { useLivePull } from "@/lib/live/use-live-pull";
import { CALENDAR_BACKGROUND_POLL_MS } from "@/calendar-core/src/calendar-refresh";
import type { CalendarAPIOperations } from "@/lib/models/calendar-types";
import type { CalendarInvitee } from "@/lib/models/calendar-attendees";
import {
  CalendarSchedulingGoneError,
  type CalendarSchedulingNotification,
  type CalendarSchedulingRespondOptions,
  type CalendarSchedulingRespondStatus,
} from "@/lib/api/wgw/calendar-scheduling";
import { useIntervalPollTarget, usePushBackupPoll } from "@/lib/live/use-push-backup-poll";
import { readBrowserOnline, subscribeBrowserOnline } from "@/lib/offline/core/browser-online";
import {
  readCalendarInviteesDirectory,
  readCalendarSchedulingInbox,
  writeCalendarInviteesDirectory,
  writeCalendarSchedulingInbox,
} from "@/lib/offline/calendars/calendars-scheduling-offline-store";
import { setCalendarsSchedulingConflictListener } from "@/lib/offline/calendars/calendars-sync-conflicts";
import { resolveCalendarsOfflineUsername } from "@/lib/offline/core/offline-session";
import { linkedInviteUid } from "@/calendar-core/src/calendar-route-search";

export type UseCalendarInvitationsOptions = {
  username?: string;
  onResponded?: () => void;
  onError?: (error: unknown) => void;
  onSchedulingConflict?: (notificationIds: string[]) => void;
};

function cacheUsername(sessionUsername?: string): string | null {
  return resolveCalendarsOfflineUsername(sessionUsername);
}

function useInviteesDirectory(
  operations: CalendarAPIOperations | undefined,
  username: string | null,
) {
  const [invitees, setInvitees] = useState<CalendarInvitee[]>([]);
  const [canSubmitEmail, setCanSubmitEmail] = useState(false);
  // Rebuilt whenever the bootstrap data changes; the directory is the account's, so
  // only whether it can be read (and for whom) decides a reload, never the object.
  const listInviteesRef = useRef(operations?.listInvitees);
  listInviteesRef.current = operations?.listInvitees;
  const canListInvitees = Boolean(operations?.listInvitees);

  useEffect(() => {
    // Per run: a cancelled run must not mark the next one loaded or block its read. Until this
    // run holds a server read, online and visible signals ask again.
    let loaded = false;
    let inFlight = false;
    let cancelled = false;
    const paintCached = () => {
      if (!username) return;
      void readCalendarInviteesDirectory(username).then((cached) => {
        if (cancelled || loaded) return;
        setInvitees(cached?.list ?? []);
        setCanSubmitEmail(cached?.canSubmitEmail ?? false);
      });
    };
    const load = () => {
      const listInvitees = listInviteesRef.current;
      if (!canListInvitees || !listInvitees) {
        if (!username) {
          setInvitees([]);
          setCanSubmitEmail(false);
          return;
        }
        paintCached();
        return;
      }
      if (loaded || inFlight) return;
      if (!readBrowserOnline()) {
        paintCached();
        return;
      }
      inFlight = true;
      void listInvitees()
        .then(async (next) => {
          if (cancelled) return;
          loaded = true;
          setInvitees(next.list);
          setCanSubmitEmail(next.canSubmitEmail);
          if (username) await writeCalendarInviteesDirectory(username, next);
        })
        .catch(() => {
          if (!cancelled) paintCached();
        })
        .finally(() => {
          inFlight = false;
        });
    };
    load();
    if (!canListInvitees) {
      return () => {
        cancelled = true;
      };
    }
    // Offline start or a failed read: the next online or visible signal asks again.
    const onVisibilityChange = () => {
      if (!document.hidden) load();
    };
    const unsubscribeOnline = subscribeBrowserOnline(() => {
      if (readBrowserOnline()) load();
    });
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      cancelled = true;
      unsubscribeOnline();
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [canListInvitees, username]);

  return { invitees, canSubmitEmail };
}

export function useCalendarInvitations(
  operations?: CalendarAPIOperations,
  options?: UseCalendarInvitationsOptions,
) {
  const [notifications, setNotifications] = useState<CalendarSchedulingNotification[]>([]);
  const [busy, setBusy] = useState(false);
  const refreshInFlightRef = useRef(false);
  // The operations object is rebuilt on every bootstrap patch; reading it through a ref keeps
  // `refresh` stable, so the list is not asked for again each time the data changes.
  const operationsRef = useRef(operations);
  operationsRef.current = operations;
  const canListNotifications = Boolean(operations?.listSchedulingNotifications);
  const username = cacheUsername(options?.username);
  const { invitees, canSubmitEmail } = useInviteesDirectory(operations, username);

  /** Resolves false only when the server list failed (the cache is shown instead). */
  const refresh = useCallback(async (): Promise<boolean> => {
    const listSchedulingNotifications = operationsRef.current?.listSchedulingNotifications;
    if (!canListNotifications || !listSchedulingNotifications) {
      if (username) {
        const cached = await readCalendarSchedulingInbox(username);
        setNotifications(cached);
      } else {
        setNotifications([]);
      }
      return true;
    }
    refreshInFlightRef.current = true;
    try {
      if (!readBrowserOnline()) {
        if (username) {
          setNotifications(await readCalendarSchedulingInbox(username));
        }
        return true;
      }
      try {
        const next = await listSchedulingNotifications();
        setNotifications(next);
        if (username) await writeCalendarSchedulingInbox(username, next);
        return true;
      } catch {
        if (username) {
          setNotifications(await readCalendarSchedulingInbox(username));
        }
        return false;
      }
    } finally {
      refreshInFlightRef.current = false;
    }
  }, [canListNotifications, username]);

  /** Resolves false when a fetch already in flight (sent earlier) was skipped. */
  const refreshIfIdle = useCallback(async (): Promise<boolean> => {
    if (refreshInFlightRef.current) return false;
    return refresh();
  }, [refresh]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    if (!canListNotifications) return;
    if (typeof window === "undefined") return;

    let cancelled = false;

    const runSilentRefresh = () => {
      if (cancelled || busy) return;
      if (typeof document !== "undefined" && document.hidden) return;
      void refreshIfIdle().catch(() => undefined);
    };

    const onVisibilityChange = () => {
      if (!document.hidden) runSilentRefresh();
    };
    document.addEventListener("visibilitychange", onVisibilityChange);

    return () => {
      cancelled = true;
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [busy, canListNotifications, refreshIfIdle]);

  // The invitations backup poll: armed only while push is down (#2582). A pushed
  // `CalendarEvent` state refreshes them (below), as delivering an invitation
  // writes the invitee's event copy, so while push is connected no timer runs.
  const busyRef = useRef(busy);
  busyRef.current = busy;
  // Stable, so a busy flip does not restart the timer.
  const pollTick = useCallback(() => {
    if (busyRef.current || (typeof document !== "undefined" && document.hidden)) return;
    void refreshIfIdle().catch(() => undefined);
  }, [refreshIfIdle]);
  usePushBackupPoll(
    useIntervalPollTarget(canListNotifications ? pollTick : null),
    CALENDAR_BACKGROUND_POLL_MS,
  );

  useLivePull("CalendarInvitations", () => {
    if (!canListNotifications || busy) return;
    if (typeof document !== "undefined" && document.hidden) return;
    // Hidden, busy and missing-list exits stay void: the visibility handler and
    // `respond` refresh later, and `false` would pin `CalendarEvent` unconfirmed.
    return refreshIfIdle().catch(() => false);
  });

  const dropNotifications = useCallback((ids: string[]) => {
    if (ids.length === 0) return;
    setNotifications((current) => current.filter((row) => !ids.includes(row.id)));
  }, []);

  useEffect(() => {
    setCalendarsSchedulingConflictListener((ids) => {
      // Every outbox flush reports, so an empty list means "no conflicts".
      if (ids.length === 0) return;
      dropNotifications(ids);
      options?.onSchedulingConflict?.(ids);
    });
    return () => setCalendarsSchedulingConflictListener(undefined);
  }, [dropNotifications, options?.onSchedulingConflict]);

  const respond = useCallback(
    async (
      id: string,
      status: CalendarSchedulingRespondStatus,
      respondOptions?: CalendarSchedulingRespondOptions,
    ) => {
      if (!operations?.respondSchedulingNotification) return;
      setBusy(true);
      try {
        await operations.respondSchedulingNotification(id, status, respondOptions);
        const next = (current: CalendarSchedulingNotification[]) =>
          current.map((row) => (row.id === id ? { ...row, participationStatus: status } : row));
        setNotifications(next);
        if (username) {
          const cached = await readCalendarSchedulingInbox(username);
          await writeCalendarSchedulingInbox(username, next(cached));
        }
        if (readBrowserOnline()) {
          await refresh();
        }
        options?.onResponded?.();
      } catch (error) {
        if (error instanceof CalendarSchedulingGoneError) {
          dropNotifications([id]);
        }
        options?.onError?.(error);
        throw error;
      } finally {
        setBusy(false);
      }
    },
    [dropNotifications, operations, options?.onError, options?.onResponded, refresh, username],
  );

  const dismiss = useCallback(
    async (id: string) => {
      if (!operations?.dismissSchedulingNotification) return;
      setBusy(true);
      try {
        await operations.dismissSchedulingNotification(id);
        setNotifications((current) => current.filter((row) => row.id !== id));
        if (username) {
          const cached = await readCalendarSchedulingInbox(username);
          await writeCalendarSchedulingInbox(
            username,
            cached.filter((row) => row.id !== id),
          );
        }
      } finally {
        setBusy(false);
      }
    },
    [operations, username],
  );

  return {
    notifications,
    invitees,
    canSubmitEmail,
    busy,
    respond,
    dismiss,
    refresh,
    refreshIfIdle,
  };
}

/** True when a notification link (`?invite=<uid>`) opened this page: the panel starts open. */
export const linkOpen = () => linkedInviteUid() !== null;
