import { useCallback } from "react";
import { CalendarSchedulingGoneError } from "@/lib/api/wgw/calendar-scheduling";
import type { CalendarUILabels } from "@/calendar-core/src/calendar-labels";

/** The toasts for an invitation that failed to answer or was cancelled while open. */
export function useCalendarInvitationToasts(
  L: Pick<CalendarUILabels, "toastInvitationCancelled" | "toastRsvpFailed">,
  showError: (message: string) => void,
) {
  const handleInvitationError = useCallback(
    (error: unknown) => {
      showError(
        error instanceof CalendarSchedulingGoneError
          ? L.toastInvitationCancelled
          : L.toastRsvpFailed,
      );
    },
    [L.toastInvitationCancelled, L.toastRsvpFailed, showError],
  );
  const handleSchedulingConflict = useCallback(() => {
    showError(L.toastInvitationCancelled);
  }, [L.toastInvitationCancelled, showError]);
  return { handleInvitationError, handleSchedulingConflict };
}
