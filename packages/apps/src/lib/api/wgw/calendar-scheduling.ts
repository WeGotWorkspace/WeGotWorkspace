import { isExternalAccount } from "@/lib/api/wgw/external-account";
import { WgwRequestError } from "@/lib/api/wgw/request-error";
import { wgwFetch, wgwInviteesRead, wgwReadJson, wgwSignedInUsername } from "@/lib/api/wgw/http";
import { createTabSharedRead, TAB_READ_KEEP_MS } from "@/lib/api/wgw/tab-shared-read";
import type { CalendarInvitee, CalendarParticipationStatus } from "@/lib/models/calendar-attendees";

export type CalendarSchedulingNotification = {
  id: string;
  uid: string;
  method: string;
  title: string;
  organizerEmail: string | null;
  organizerName?: string | null;
  start?: string | null;
  /** DTSTART has no time: `start` is the UTC midnight of that date. */
  allDay?: boolean;
  end?: string | null;
  location?: string | null;
  /** First conference href from CONFERENCE / URL / X-GOOGLE / Microsoft X-prop. */
  url?: string | null;
  color?: string | null;
  recurring?: boolean;
  participationStatus: CalendarParticipationStatus;
  eventId?: string | null;
  etag?: string;
};

export type CalendarSchedulingRespondStatus = "accepted" | "tentative" | "declined";

export type CalendarSchedulingRespondScope = "this" | "future";

export type CalendarSchedulingRespondOptions = {
  calendarId?: string;
  recurrenceId?: string;
  scope?: CalendarSchedulingRespondScope;
};

/** The invitations inbox: the Calendar view, its bell and the Overview ask together on open. */
const notificationsRead = createTabSharedRead<CalendarSchedulingNotification[]>({
  load: async () => {
    const response = await wgwFetch("/calendars/scheduling/notifications");
    if (!response.ok) throw new WgwRequestError("Could not load invitations", response.status);
    const body = (await wgwReadJson(response)) as { list?: CalendarSchedulingNotification[] };
    return Array.isArray(body.list) ? body.list : [];
  },
  identity: () => wgwSignedInUsername() ?? "",
  keepMs: TAB_READ_KEEP_MS,
  dropOnPush: true,
});

export async function fetchCalendarSchedulingNotifications(): Promise<
  CalendarSchedulingNotification[]
> {
  return structuredClone(await notificationsRead.read());
}

export type CalendarInviteesResponse = {
  list: CalendarInvitee[];
  canSubmitEmail: boolean;
};

/**
 * The invitee directory, one read per browser for a few seconds (every app that
 * opens shows it). `fresh` asks the server again: a picker the user is typing in.
 */
export async function fetchCalendarSchedulingInvitees(opts?: {
  fresh?: boolean;
}): Promise<CalendarInviteesResponse> {
  // Someone from outside has no address book (#2841 chunk G): the server refuses it, so do not
  // ask. Their pickers offer the Project's people; a typed address invites a guest (#1915).
  if (isExternalAccount()) return { list: [], canSubmitEmail: true };
  const read = await (opts?.fresh ? wgwInviteesRead.readFresh() : wgwInviteesRead.read());
  if (!read.ok) throw new WgwRequestError("Could not load invitees", read.status);
  const body = read.json as {
    list?: CalendarInvitee[];
    canSubmitEmail?: boolean;
  };
  return {
    list: Array.isArray(body.list) ? body.list : [],
    canSubmitEmail: body.canSubmitEmail === true,
  };
}

/** Invite was cancelled or deleted before the queued RSVP could land. */
export class CalendarSchedulingGoneError extends Error {
  readonly notificationId: string;

  constructor(notificationId: string, message = "This invitation was cancelled") {
    super(message);
    this.name = "CalendarSchedulingGoneError";
    this.notificationId = notificationId;
  }
}

function throwUnlessSchedulingOk(
  response: Response,
  notificationId: string,
  fallback: string,
): void {
  if (response.ok || response.status === 204) return;
  if (response.status === 404 || response.status === 410) {
    throw new CalendarSchedulingGoneError(notificationId);
  }
  throw new WgwRequestError(fallback, response.status);
}

export async function respondCalendarSchedulingNotification(
  notificationId: string,
  participationStatus: CalendarSchedulingRespondStatus,
  options?: CalendarSchedulingRespondOptions,
): Promise<CalendarSchedulingNotification> {
  const body: {
    participationStatus: CalendarSchedulingRespondStatus;
    calendarId?: string;
    recurrenceId?: string;
    scope?: CalendarSchedulingRespondScope;
  } = { participationStatus };
  const calendarId = options?.calendarId;
  if (calendarId && participationStatus !== "declined") {
    body.calendarId = calendarId;
  }
  if (options?.recurrenceId) body.recurrenceId = options.recurrenceId;
  if (options?.scope) body.scope = options.scope;
  const response = await notificationsRead.afterWrite(() =>
    wgwFetch(`/calendars/scheduling/notifications/${encodeURIComponent(notificationId)}/respond`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  );
  throwUnlessSchedulingOk(response, notificationId, "Could not send RSVP");
  return (await wgwReadJson(response)) as CalendarSchedulingNotification;
}

export async function dismissCalendarSchedulingNotification(notificationId: string): Promise<void> {
  const response = await notificationsRead.afterWrite(() =>
    wgwFetch(`/calendars/scheduling/notifications/${encodeURIComponent(notificationId)}`, {
      method: "DELETE",
    }),
  );
  throwUnlessSchedulingOk(response, notificationId, "Could not dismiss invitation");
}
