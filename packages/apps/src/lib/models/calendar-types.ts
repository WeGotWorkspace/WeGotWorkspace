import type { TeamOwnerOption } from "@/lib/sharing/team-owner-options";
import type { CalendarAttendee, CalendarInvitee } from "@/lib/models/calendar-attendees";
import type { SharePrincipalKind } from "@/lib/sharing/collection-share";
import type {
  CalendarSchedulingNotification,
  CalendarSchedulingRespondOptions,
  CalendarSchedulingRespondStatus,
} from "@/lib/api/wgw/calendar-scheduling";
import type { CalendarEventImportResult } from "@/lib/api/wgw/calendar";
import type {
  JmapCalendarEvent,
  JSCalendarAlert,
  JSCalendarLink,
  JSCalendarPatchObject,
  JSCalendarRecurrenceRule,
} from "@/lib/jmap-client";

/** OpenAPI CalendarRights, plus draft `mayWriteAll` when a client sends RFC-shaped grants. */
export type CalendarShareRights = {
  mayRead?: boolean;
  mayWrite?: boolean;
  mayWriteAll?: boolean;
  mayShare?: boolean;
  mayDelete?: boolean;
};

export type CalendarShareWith = Record<string, CalendarShareRights | null>;

export type CalendarSharePrincipal = {
  id: string;
  displayName: string;
  principalType: SharePrincipalKind;
  memberCount?: number;
};

/**
 * UI-facing calendar collection. Events travel as JSCalendar wire objects
 * (`JmapCalendarEvent` — plain JSON, safe for Dexie and mocks); views convert
 * to the calendar-engine's Temporal model via calendar-event-model.ts.
 */
export type CalendarDirectoryGroup = TeamOwnerOption;

export type CalendarInfo = {
  id: string;
  name: string;
  color: string;
  /** JMAP/CalDAV `sortOrder` / `calendar-order`; lower sorts first in the sidebar. */
  sortOrder?: number;
  isVisible?: boolean;
  isDefault?: boolean;
  mayWrite?: boolean;
  mayDelete?: boolean;
  /** Personal owners are true; group/sharee collections are false. Omitted = owner on personal. */
  mayShare?: boolean;
  /** Inbound ACL sharee. When omitted, sidebar partition falls back to `mayShare === false` minus group/subscription. */
  isSharee?: boolean;
  scope?: "personal" | "group";
  groupSlug?: string | null;
  /**
   * Owner-visible ICS/webcal subscription id from JMAP `Calendar.subscriptionId`.
   * Distinct from JMAP `isSubscribed` (visibility).
   */
  subscriptionId?: string | null;
  /** Normalized source URL from `CalendarSubscription/get` (#3228); UI-only cache. */
  subscriptionUrl?: string;
  /** The public ICS/webcal feed's mode while published (writers only); omitted when unpublished. */
  publicFeed?: CalendarFeedMode | null;
  /** Owner map of username / `groups/{slug}` → rights. Recipients see null. */
  shareWith?: CalendarShareWith | null;
  /** The Project this calendar belongs to (#817 B1); omitted for none. */
  projectId?: string | null;
  /** JMAP `myRights.mayRename`; false on the owner side of a Project calendar. */
  mayRename?: boolean;
};

export type CalendarUIData = {
  calendars: CalendarInfo[];
  events: JmapCalendarEvent[];
  groups?: CalendarDirectoryGroup[];
};

export type CalendarViewId = "month" | "week" | "day" | "year";

/** Grid (calendar) vs list presentation for the selected time-range view. */
export type CalendarPresentation = "grid" | "list";

export type CalendarEventDraft = {
  /**
   * Optional persist id. Offline create reuses an engine `local-` key so the
   * working-set map key and Dexie row stay aligned (`eventId` === map key).
   */
  id?: string;
  calendarId: string;
  title: string;
  /** JSCalendar LocalDateTime, e.g. "2033-01-10T10:00:00". */
  start: string;
  /** ISO 8601 duration, e.g. "PT1H" / "P1D". */
  duration: string;
  /**
   * JSCalendar `timeZone`: IANA id when fixed; omit on create / `null` on patch
   * for floating (local wall) time. All-day events omit a timed zone.
   * Timed creates send the device IANA id (`defaultTimedEventTimeZone`).
   */
  timeZone?: string | null;
  allDay?: boolean;
  location?: string;
  description?: string;
  /** JSCalendar recurrence; `null` clears an existing rule on patch. */
  recurrenceRules?: JSCalendarRecurrenceRule[] | null;
  /** JSCalendar `freeBusyStatus`. Default on create is `"busy"`. */
  freeBusyStatus?: "busy" | "free";
  /**
   * JSCalendar `alerts` map. Omit on create when empty; `null` on patch clears
   * existing alarms.
   */
  alerts?: Record<string, JSCalendarAlert> | null;
  /**
   * JSCalendar single-instance patches / exclusions keyed by LocalDateTime.
   * On patch: `null` clears the map; a key mapped to `null` removes that override
   * (needed because some servers deep-merge override maps and cannot drop keys
   * by omission).
   */
  recurrenceOverrides?: Record<string, JSCalendarPatchObject | null> | null;
  attendees?: CalendarAttendee[];
  organizer?: { email: string; name?: string };
  /**
   * JSCalendar `links` map. Create omits when empty; `null` on patch clears
   * the stored conference href.
   */
  links?: Record<string, JSCalendarLink> | null;
};

export type CalendarEventPatch = Partial<Omit<CalendarEventDraft, "calendarId" | "id">> & {
  calendarId?: string;
};

export type CalendarDraft = {
  name: string;
  color: string;
  groupSlug?: string | null;
};

export type CalendarPatch = {
  name?: string;
  color?: string;
  groupSlug?: string | null;
  shareWith?: CalendarShareWith | null;
};

export type CalendarSubscriptionDraft = {
  url: string;
  name?: string;
  color?: string;
  groupSlug?: string | null;
};

export type CalendarSubscriptionInfo = {
  id: string;
  url: string;
  calendarId: string;
  name?: string | null;
  color?: string | null;
  lastFetchedAt?: string | null;
};

export type CalendarFeedMode = "full" | "busy";

export type CalendarFeedInfo = {
  httpsUrl: string;
  webcalUrl: string;
  mode: CalendarFeedMode;
};

export type CalendarAPIOperations = {
  createEvent: (draft: CalendarEventDraft) => Promise<JmapCalendarEvent>;
  patchEvent: (eventId: string, patch: CalendarEventPatch) => Promise<JmapCalendarEvent>;
  deleteEvent: (eventId: string) => Promise<void>;
  importEvents?: (
    icsText: string,
    opts: { calendarId: string },
  ) => Promise<CalendarEventImportResult>;
  createCalendar?: (draft: CalendarDraft) => Promise<CalendarInfo>;
  patchCalendar?: (calendarId: string, patch: CalendarPatch) => Promise<CalendarInfo>;
  deleteCalendar?: (calendarId: string) => Promise<void>;
  subscribeCalendar?: (draft: CalendarSubscriptionDraft) => Promise<CalendarInfo>;
  getCalendarSubscription?: (subscriptionId: string) => Promise<CalendarSubscriptionInfo>;
  unsubscribeCalendar?: (subscriptionId: string) => Promise<void>;
  refreshStaleCalendarSubscriptions?: () => Promise<boolean>;
  getCalendarFeed?: (calendarId: string) => Promise<CalendarFeedInfo | null>;
  publishCalendarFeed?: (calendarId: string, mode?: CalendarFeedMode) => Promise<CalendarFeedInfo>;
  unpublishCalendarFeed?: (calendarId: string) => Promise<void>;
  listSchedulingNotifications?: () => Promise<CalendarSchedulingNotification[]>;
  respondSchedulingNotification?: (
    notificationId: string,
    status: CalendarSchedulingRespondStatus,
    options?: CalendarSchedulingRespondOptions,
  ) => Promise<void>;
  dismissSchedulingNotification?: (notificationId: string) => Promise<void>;
  listInvitees?: () => Promise<{ list: CalendarInvitee[]; canSubmitEmail: boolean }>;
  searchSharePrincipals?: (query: string) => Promise<CalendarSharePrincipal[]>;
};
