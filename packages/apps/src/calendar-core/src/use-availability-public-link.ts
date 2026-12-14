import { useCallback, useEffect, useRef, useState } from "react";
import { useAppToast } from "@/hooks/use-app-toast";
import { useOnReconnect } from "@/hooks/use-connectivity";
import type { CalendarAvailabilityPublicLinkOperations } from "@/lib/api/wgw/calendar-availability-public-link";
import { getConnectivitySnapshot, isFetchNetworkError } from "@/lib/offline/core/browser-online";
import { copyShareText } from "@/share-ui/share-path-utils";
import { calendarAvailabilityLinkLabels as labels } from "@/calendar-core/src/calendar-availability-link-labels";
import { defaultCalendarAvailabilityPublicLinkOperations } from "@/calendar-core/src/calendar-availability-link-source";
import { loadServerSettings, type ServerSettingsPhase } from "@/lib/server-settings-load";
import type { CalendarAvailabilityPublicLink } from "@wgw/openapi-types/calendars-types";

export type AvailabilityPublicLinkController = {
  phase: ServerSettingsPhase;
  /** The link as the server last returned it; null until the first read. */
  link: CalendarAvailabilityPublicLink | null;
  /** A turn on, new link or turn off is in flight. */
  busy: boolean;
  setEnabled: (enabled: boolean) => Promise<void>;
  /** false: Busy only. true: follow the per-calendar detail choices. */
  setFollowDetails: (followDetails: boolean) => Promise<void>;
  regenerate: () => Promise<void>;
  copy: () => Promise<void>;
  retry: () => void;
};

class PublicLinkOfflineError extends Error {}

function isOffline(error: unknown): boolean {
  return error instanceof PublicLinkOfflineError || isFetchNetworkError(error);
}

/**
 * The public availability link (#2406): read fresh when the edit dialog opens, changed by
 * explicit actions (turn on, new link, Busy only, turn off), never cached locally. An open dialog
 * re-reads when the window returns to front or the connection comes back.
 */
export function useAvailabilityPublicLink(
  operations: CalendarAvailabilityPublicLinkOperations = defaultCalendarAvailabilityPublicLinkOperations(),
): AvailabilityPublicLinkController {
  const { showError, showSuccess } = useAppToast();
  const operationsRef = useRef(operations);
  operationsRef.current = operations;
  const [phase, setPhase] = useState<ServerSettingsPhase>("loading");
  const [link, setLink] = useState<CalendarAvailabilityPublicLink | null>(null);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const requestRef = useRef(0);
  const linkRef = useRef(link);
  linkRef.current = link;

  const apply = useCallback((next: CalendarAvailabilityPublicLink) => {
    linkRef.current = next;
    setLink(next);
    setPhase("ready");
  }, []);

  const load = useCallback(
    (quiet: boolean) =>
      loadServerSettings({
        quiet,
        requestRef,
        read: () => operationsRef.current.load(),
        isDirty: () => busyRef.current,
        isOffline,
        setPhase,
        apply,
      }),
    [apply],
  );

  useEffect(() => {
    void load(false);
    return () => {
      requestRef.current += 1;
    };
  }, [load]);

  const phaseRef = useRef(phase);
  phaseRef.current = phase;
  const refresh = useCallback(() => {
    if (busyRef.current) return;
    if (phaseRef.current === "ready") void load(true);
    else if (phaseRef.current !== "loading") void load(false);
  }, [load]);
  useOnReconnect(refresh);
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === "visible") refresh();
    };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", onVisible);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", onVisible);
    };
  }, [refresh]);

  const run = useCallback(
    async (action: () => Promise<CalendarAvailabilityPublicLink | void>, success?: string) => {
      if (busyRef.current) return;
      busyRef.current = true;
      setBusy(true);
      try {
        if (!getConnectivitySnapshot()) throw new PublicLinkOfflineError();
        requestRef.current += 1;
        const next = await action();
        // A read that started during the request may carry the pre-mutation body.
        requestRef.current += 1;
        apply(next ?? { enabled: false });
        if (success) showSuccess(success);
      } catch (error) {
        showError(isOffline(error) ? labels.publicLinkSaveOffline : labels.publicLinkSaveError);
      } finally {
        busyRef.current = false;
        setBusy(false);
      }
    },
    [apply, showError, showSuccess],
  );

  const setEnabled = useCallback(
    (enabled: boolean) =>
      run(
        async () => {
          if (enabled) return operationsRef.current.turnOn();
          await operationsRef.current.turnOff();
          return { enabled: false };
        },
        enabled ? labels.publicLinkOn : labels.publicLinkOff,
      ),
    [run],
  );

  const regenerate = useCallback(
    () => run(() => operationsRef.current.regenerate(), labels.publicLinkRegenerated),
    [run],
  );

  const setFollowDetails = useCallback(
    (followDetails: boolean) => run(() => operationsRef.current.setFollowDetails(followDetails)),
    [run],
  );

  const copy = useCallback(async () => {
    const url = linkRef.current?.httpsUrl;
    if (url && (await copyShareText(url))) showSuccess(labels.publicLinkCopied);
  }, [showSuccess]);

  return {
    phase,
    link,
    busy,
    setEnabled,
    setFollowDetails,
    regenerate,
    copy,
    retry: () => void load(false),
  };
}
