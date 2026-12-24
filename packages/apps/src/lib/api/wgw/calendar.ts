import { ApiError, UnexpectedApiResponseError } from "@/lib/api/api-error";
import {
  wgwApiBaseUrl,
  wgwFetch,
  wgwFetchPrincipal,
  wgwReadJson,
  wgwSettingsStateRead,
} from "@/lib/api/wgw/http";
import {
  JmapCalendarsClient,
  JmapClient,
  type JmapCalendar,
  type JmapCalendarEvent,
} from "@/lib/jmap-client";
import type { CalendarAppBootstrap } from "@/lib/api/mock/calendar-bootstrap";
import type {
  CalendarDirectoryGroup,
  CalendarDraft,
  CalendarEventDraft,
  CalendarEventPatch,
  CalendarInfo,
  CalendarPatch,
} from "@/lib/models/calendar-types";
import {
  calendarInfoFromJmap,
  calendarSharePrincipalsFromDirectory,
  filterCalendarSharePrincipals,
  mapCalendarDirectoryGroups,
  type CalendarSharePrincipal,
} from "@/lib/calendar/calendar-share";
import { fetchCalendarSchedulingInvitees } from "@/lib/api/wgw/calendar-scheduling";
import { draftToJmapEvent, patchToJmapPartial } from "@/lib/calendar/calendar-wire";
import { calendarBootstrapWindow, type CalendarUtcRange } from "@/lib/calendar-load-window";
import {
  cachedCollectionAudience,
  cachedItemAudience,
  wakeAfterCollectionWrite,
} from "@/lib/offline/core/collection-check-now";

/**
 * Calendar transport: the vendored jmap-client over the JMAP envelope
 * (`/api/v1/jmap`), with auth/refresh delegated to wgwFetch. The bootstrap
 * fetches a fixed window around today, periods outside it load on demand
 * (`fetchCalendarEventsInRangeLive`); incremental `/changes`-based polling is
 * a documented follow-up (the envelope supports it — see
 * packages/api/docs/calendars/jmap-envelope.md).
 */

/**
 * JmapClient fetches sessionUrl and the session's absolute apiUrl verbatim;
 * this bridge routes both through wgwFetch (bearer + refresh) by reducing the
 * URL back to an API-relative path.
 */
function toApiRelativePath(input: string): string {
  const base = wgwApiBaseUrl();
  const url = new URL(input, window.location.origin);
  const path = url.pathname + url.search;
  return path.startsWith(base) ? path.slice(base.length) : path;
}

let cachedClient: JmapClient | null = null;

/**
 * Fresh authenticated client. The JmapEventsAdapter needs its OWN client:
 * JmapClient tracks per-type sync states, and sharing one instance with the
 * set transport would advance the state past dialog writes — the adapter's
 * next /changes would then see an empty delta and miss them.
 */
export function createCalendarJmapClient(): JmapClient {
  return new JmapClient({
    sessionUrl: "/jmap/session",
    fetch: (input, init) => wgwFetch(toApiRelativePath(input), init ?? {}),
  });
}

/** Shared client for the set/bootstrap transport (session cached per page). */
export function calendarJmapClient(): JmapClient {
  if (!cachedClient) {
    cachedClient = createCalendarJmapClient();
  }
  return cachedClient;
}

/** Test-only: drop the memoized client (and its session). */
export function resetCalendarJmapClientForTests(): void {
  cachedClient = null;
}

async function connectedCalendars(client: JmapClient = calendarJmapClient()): Promise<{
  calendars: JmapCalendarsClient;
  accountId: string;
}> {
  if (!client.isConnected) {
    await client.connect();
  }
  return { calendars: new JmapCalendarsClient(client), accountId: client.primaryAccountId() };
}

function toCalendarInfo(calendar: JmapCalendar): CalendarInfo {
  return calendarInfoFromJmap(calendar);
}

/**
 * Events for one period outside the bootstrap window (#1675). Uses the shared
 * set/bootstrap client: the inbound adapter's `/changes` state stays untouched.
 */
export async function fetchCalendarEventsInRangeLive(
  range: CalendarUtcRange,
  client?: JmapClient,
): Promise<JmapCalendarEvent[]> {
  const { calendars, accountId } = await connectedCalendars(client);
  const response = await calendars.getCalendarEventsInRange(accountId, range);
  return response.list;
}

/** Bootstrap against any client — the mock api source reuses this with a MockJmapServer client. */
export async function fetchCalendarBootstrapForClient(
  client: JmapClient,
  session: CalendarAppBootstrap["session"] | Promise<CalendarAppBootstrap["session"]>,
  window: CalendarUtcRange = calendarBootstrapWindow(),
): Promise<CalendarAppBootstrap> {
  const calendarsAndEvents = connectedCalendars(client).then(({ calendars, accountId }) =>
    Promise.all([
      calendars.getCalendars(accountId),
      calendars.getCalendarEventsInRange(accountId, window),
    ]),
  );
  const groups = loadCalendarDirectoryGroups();
  // Awaited after the session, so a failing session still surfaces as the error.
  calendarsAndEvents.catch(() => undefined);
  const resolvedSession = await session;
  const [calendarGet, events] = await calendarsAndEvents;

  return {
    session: resolvedSession,
    data: {
      calendars: calendarGet.list.map(toCalendarInfo),
      events: events.list,
      groups: await groups,
    },
  };
}

/** `undefined` when the Teams could not be loaded: not the same as "no Team". */
export async function loadCalendarDirectoryGroups(): Promise<CalendarDirectoryGroup[] | undefined> {
  try {
    const settingsRead = await wgwSettingsStateRead.read();
    if (!settingsRead.ok) return undefined;
    const settings = settingsRead.json as {
      groups?: { id: string; displayName: string; isTeamAdmin?: boolean }[];
    };
    return Array.isArray(settings.groups) ? mapCalendarDirectoryGroups(settings.groups) : undefined;
  } catch {
    return undefined;
  }
}

/** `window` defaults to today's bootstrap window; pass the one the cache write uses. */
export async function fetchCalendarLiveBootstrap(
  window?: CalendarUtcRange,
): Promise<CalendarAppBootstrap> {
  return fetchCalendarBootstrapForClient(calendarJmapClient(), wgwFetchPrincipal(), window);
}

export async function createCalendarEventLive(
  draft: CalendarEventDraft,
  client?: JmapClient,
): Promise<JmapCalendarEvent> {
  const { calendars, accountId } = await connectedCalendars(client);
  const response = await calendars.setCalendarEvents({
    accountId,
    create: { "create-1": draftToJmapEvent(draft) },
  });
  const created = response.created?.["create-1"];
  if (!created?.id)
    throw new UnexpectedApiResponseError("CalendarEvent/set returned no created id");
  const get = await calendars.getCalendarEvents(accountId, [created.id]);
  const event = get.list[0];
  if (!event) throw new UnexpectedApiResponseError("Created event could not be fetched");
  wakeAfterCollectionWrite([
    cachedCollectionAudience("calendars", Object.keys(event.calendarIds ?? {})),
  ]);
  return event;
}

export async function patchCalendarEventLive(
  eventId: string,
  patch: CalendarEventPatch,
  client?: JmapClient,
): Promise<JmapCalendarEvent> {
  const before = cachedItemAudience("calendars", eventId);
  const { calendars, accountId } = await connectedCalendars(client);
  await calendars.setCalendarEvents({
    accountId,
    update: { [eventId]: patchToJmapPartial(patch) },
  });
  const get = await calendars.getCalendarEvents(accountId, [eventId]);
  const event = get.list[0];
  if (!event) throw new UnexpectedApiResponseError("Updated event could not be fetched");
  wakeAfterCollectionWrite([
    before,
    cachedCollectionAudience("calendars", Object.keys(event.calendarIds ?? {})),
  ]);
  return event;
}

export async function deleteCalendarEventLive(eventId: string, client?: JmapClient): Promise<void> {
  const before = cachedItemAudience("calendars", eventId);
  const { calendars, accountId } = await connectedCalendars(client);
  await calendars.setCalendarEvents({ accountId, destroy: [eventId] });
  wakeAfterCollectionWrite([before]);
}

export async function createCalendarLive(
  draft: CalendarDraft,
  client?: JmapClient,
): Promise<CalendarInfo> {
  const { calendars, accountId } = await connectedCalendars(client);
  const response = await calendars.setCalendars({
    accountId,
    create: {
      "create-1": {
        name: draft.name,
        color: draft.color,
        ...(draft.groupSlug?.trim() ? { groupSlug: draft.groupSlug.trim() } : {}),
      } as JmapCalendar,
    },
  });
  const created = response.created?.["create-1"];
  if (!created?.id) throw new UnexpectedApiResponseError("Calendar/set returned no created id");
  const get = await calendars.getCalendars(accountId, [created.id]);
  const calendar = get.list[0];
  if (!calendar) throw new UnexpectedApiResponseError("Created calendar could not be fetched");
  const info = toCalendarInfo(calendar);
  wakeAfterCollectionWrite([], info);
  return info;
}

export async function patchCalendarLive(
  calendarId: string,
  patch: CalendarPatch,
  client?: JmapClient,
): Promise<CalendarInfo> {
  const before = cachedCollectionAudience("calendars", [calendarId]);
  const { calendars, accountId } = await connectedCalendars(client);
  await calendars.setCalendars({
    accountId,
    update: { [calendarId]: patch as Partial<JmapCalendar> },
  });
  const get = await calendars.getCalendars(accountId, [calendarId]);
  const calendar = get.list[0];
  if (!calendar) throw new UnexpectedApiResponseError("Updated calendar could not be fetched");
  const info = toCalendarInfo(calendar);
  wakeAfterCollectionWrite([before], info);
  return info;
}

export async function deleteCalendarLive(calendarId: string, client?: JmapClient): Promise<void> {
  const before = cachedCollectionAudience("calendars", [calendarId]);
  const { calendars, accountId } = await connectedCalendars(client);
  await calendars.setCalendars({
    accountId,
    destroy: [calendarId],
    onDestroyRemoveEvents: true,
  });
  wakeAfterCollectionWrite([before]);
}

export class CalendarImportError extends ApiError {
  constructor(message: string, status: number) {
    super(message, status);
    this.name = "CalendarImportError";
  }
}

export type CalendarEventImportResult = {
  list: JmapCalendarEvent[];
  errors: Array<{ index: number; message: string }>;
  /** Components the import left out; older servers omit it. */
  skipped?: { tasks: number };
};

export async function importEventsLive(
  icsText: string,
  opts: { calendarId: string; signal?: AbortSignal },
): Promise<CalendarEventImportResult> {
  if (!opts.calendarId.trim()) {
    throw new CalendarImportError("calendarId is required for ICS import", 400);
  }
  const query = `?calendarId=${encodeURIComponent(opts.calendarId)}`;
  const res = await wgwFetch(`/calendars/events/import${query}`, {
    method: "POST",
    headers: { "Content-Type": "text/calendar" },
    body: icsText,
    signal: opts.signal,
  });
  if (!res.ok) {
    let message = `POST /calendars/events/import failed (${res.status})`;
    try {
      const body = (await wgwReadJson(res)) as { error?: string };
      if (typeof body.error === "string" && body.error.trim() !== "") {
        message = body.error;
      }
    } catch {
      // Keep the status fallback when the body is not JSON.
    }
    throw new CalendarImportError(message, res.status);
  }
  const result = (await wgwReadJson(res)) as CalendarEventImportResult;
  wakeAfterCollectionWrite([cachedCollectionAudience("calendars", [opts.calendarId])]);
  return result;
}

export async function searchCalendarSharePrincipalsLive(
  query: string,
  excludeUsername?: string | null,
): Promise<CalendarSharePrincipal[]> {
  const [invitees, groups] = await Promise.all([
    fetchCalendarSchedulingInvitees({ fresh: true }),
    loadCalendarDirectoryGroups(),
  ]);
  return filterCalendarSharePrincipals(
    query,
    calendarSharePrincipalsFromDirectory({
      invitees: invitees.list,
      groups: groups ?? [],
      excludeUsername,
    }),
  );
}

/** Rename-neutral alias — Tasks and Calendar use the same live principal search. */
export const searchCollectionSharePrincipals = searchCalendarSharePrincipalsLive;
