import { isApiError } from "@/lib/api/api-error";
import {
  CALENDAR_INBOX_CAPABILITY,
  CALENDAR_SETTINGS_CAPABILITY,
  calendarExtrasCall,
  calendarExtrasRequest,
  setErrorToRequestError,
} from "@/lib/api/wgw/calendar-extras-jmap";
import { CalendarSchedulingGoneError } from "@/lib/api/wgw/calendar-scheduling-gone-error";
import { isExternalAccount } from "@/lib/api/wgw/external-account";
import { WgwRequestError } from "@/lib/api/wgw/request-error";
import { wgwInviteesRead, wgwSignedInUsername } from "@/lib/api/wgw/http";
import type { AccountRead } from "@/lib/api/wgw/shared-account-read";
import { createTabSharedRead, TAB_READ_KEEP_MS } from "@/lib/api/wgw/tab-shared-read";
import type { JmapSetError } from "@/lib/jmap-client/core/types";
import type { CalendarInvitee, CalendarParticipationStatus } from "@/lib/models/calendar-attendees";

export { CalendarSchedulingGoneError };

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

/** One page of the inbox (#3134 paging rule): the app asks for one page at a time. */
export const SCHEDULING_INBOX_PAGE_SIZE = 50;

/** The inbox stops paging here: more invitations than this are not shown. */
const SCHEDULING_INBOX_MAX_PAGES = 10;

/**
 * The scheduling inbox over JMAP (#3228): `CalendarSchedulingNotification/query`
 * with a back-referenced `/get`, one page per request, until `total` is read.
 */
async function loadCalendarSchedulingNotifications(): Promise<CalendarSchedulingNotification[]> {
  const list: CalendarSchedulingNotification[] = [];
  for (let page = 0; page < SCHEDULING_INBOX_MAX_PAGES; page += 1) {
    const [query, got] = await calendarExtrasRequest(CALENDAR_INBOX_CAPABILITY, [
      [
        "CalendarSchedulingNotification/query",
        { position: list.length, limit: SCHEDULING_INBOX_PAGE_SIZE },
      ],
      [
        "CalendarSchedulingNotification/get",
        { "#ids": { resultOf: "c0", name: "CalendarSchedulingNotification/query", path: "/ids" } },
      ],
    ]);
    const rows = Array.isArray(got?.list) ? (got.list as CalendarSchedulingNotification[]) : [];
    list.push(...rows);
    const total = typeof query?.total === "number" ? query.total : list.length;
    if (rows.length === 0 || list.length >= total) break;
  }
  return list;
}

/** The invitations inbox: the Calendar view, its bell and the Overview ask together on open. */
const notificationsRead = createTabSharedRead<CalendarSchedulingNotification[]>({
  load: loadCalendarSchedulingNotifications,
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

/**
 * One network read of the invitee directory, `CalendarInvitee/get` (#3228), in the
 * shape the shared account read keeps: `{list, canSubmitEmail}`.
 */
export async function readInviteesOverJmap(): Promise<AccountRead> {
  try {
    const response = await calendarExtrasCall(CALENDAR_SETTINGS_CAPABILITY, "CalendarInvitee/get", {
      ids: null,
    });
    const list = (Array.isArray(response.list) ? response.list : []).map((row) => {
      const { id: _id, ...person } = row as Record<string, unknown>;
      return person;
    });
    return {
      ok: true,
      status: 200,
      json: { list, canSubmitEmail: response.canSubmitEmail === true },
    };
  } catch (error) {
    if (isApiError(error)) return { ok: false, status: error.status };
    throw error;
  }
}

/** A refusal of a missing or foreign invitation is "gone": cancelled or deleted meanwhile. */
function schedulingFailure(error: unknown, notificationId: string): unknown {
  if (isApiError(error) && (error.status === 404 || error.status === 410)) {
    return new CalendarSchedulingGoneError(notificationId);
  }
  return error;
}

export async function respondCalendarSchedulingNotification(
  notificationId: string,
  participationStatus: CalendarSchedulingRespondStatus,
  options?: CalendarSchedulingRespondOptions,
): Promise<CalendarSchedulingNotification> {
  const args: {
    id: string;
    participationStatus: CalendarSchedulingRespondStatus;
    calendarId?: string;
    recurrenceId?: string;
    scope?: CalendarSchedulingRespondScope;
  } = { id: notificationId, participationStatus };
  const calendarId = options?.calendarId;
  if (calendarId && participationStatus !== "declined") {
    args.calendarId = calendarId;
  }
  if (options?.recurrenceId) args.recurrenceId = options.recurrenceId;
  if (options?.scope) args.scope = options.scope;
  try {
    const response = await notificationsRead.afterWrite(() =>
      calendarExtrasCall(CALENDAR_INBOX_CAPABILITY, "CalendarSchedulingNotification/respond", args),
    );
    return response.notification as CalendarSchedulingNotification;
  } catch (error) {
    throw schedulingFailure(error, notificationId);
  }
}

export async function dismissCalendarSchedulingNotification(notificationId: string): Promise<void> {
  let response: Record<string, unknown>;
  try {
    response = await notificationsRead.afterWrite(() =>
      calendarExtrasCall(CALENDAR_INBOX_CAPABILITY, "CalendarSchedulingNotification/set", {
        destroy: [notificationId],
      }),
    );
  } catch (error) {
    throw schedulingFailure(error, notificationId);
  }
  const refused = (response.notDestroyed as Record<string, JmapSetError> | null | undefined)?.[
    notificationId
  ];
  if (refused) {
    throw schedulingFailure(
      setErrorToRequestError(refused, "Could not dismiss invitation"),
      notificationId,
    );
  }
}
