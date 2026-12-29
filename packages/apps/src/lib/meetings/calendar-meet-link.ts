import { Temporal } from "@/lib/datetime/temporal";
import type { CalendarInfo } from "@/lib/models/calendar-types";
import type { JSCalendarLink } from "@/lib/jmap-client";
import type {
  WgwMeetPatchRoomRequest,
  WgwMeetReserveRoomRequest,
  WgwMeetRoomStatusRequest,
  WgwMeetRoomStatusResponse,
} from "@/lib/api/wgw/types";
import { meetActorPrincipal } from "@/lib/meetings/meet-invite-status";
import {
  buildMeetCollectionInviteLink,
  meetChannelIdFromPathname,
  meetMeetingIdFromPathname,
} from "@/lib/meetings/meet-route-search";
import { meetPublicChannelId } from "@/lib/meetings/meet-public-id";

/** Same pattern as PHP `CalendarMeetLinkHref::ROOM_CODE_PATTERN`. */
/** Ad-hoc meeting id. Same alphabet as `createMeetRoomCode` (no i, o, 0, 1). */
export const MEET_ROOM_CODE_PATTERN = /^[a-hj-np-z2-9]{4}-[a-hj-np-z2-9]{4}-[a-hj-np-z2-9]{4}$/;

/**
 * Chat-channel call room: the channel collection id lowercased (`chat-` +
 * uri slug, ULID-based server-side; client-suggested slugs are JMAP ids).
 * Channel rooms are persistent — never reserved or swept by the calendar
 * reservation GC (the API's `CalendarMeetLinkHref` ignores them by design).
 */
export const MEET_CHAT_ROOM_PATTERN = /^chat-[a-z0-9_-]{1,250}$/;

export const MEET_DRAFT_TTL_MS = 30 * 24 * 60 * 60 * 1000;
export const MEET_EVENT_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const CALENDAR_MEET_LINK_KEY = "meet";

const MEET_JOIN_PATHS = new Set(["/meet", "/meet/guest", "/meet/join"]);

export type CalendarMeetHrefKind = "wgw" | "https";

/** `code` = ad-hoc room; `channel` / `meeting` = persistent collection path. */
export type CalendarMeetRoomKind = "code" | "channel" | "meeting";

export type ParsedCalendarMeetHref =
  | { kind: "wgw"; href: string; room: string; roomKind: CalendarMeetRoomKind }
  | { kind: "https"; href: string };

export type CalendarMeetReserveScope = "single" | "series" | "thisAndFuture" | "thisInstance";

export type CalendarMeetRequestOptions = {
  signal?: AbortSignal;
};

/** Chat channel the event form can attach a call link for (dm rows filtered out). */
export type CalendarMeetChannelOption = {
  id: string;
  name: string;
  kind: "channel" | "meeting";
  guestRoomCode?: string | null;
};

/**
 * Event-form Meet picker rows: `#` channels only, sorted A–Z (locale-aware,
 * case-insensitive). Meeting-kind collections stay out of the list — “New
 * meeting link” is the ad-hoc path.
 */
export function calendarMeetPickerChannels(
  channels: readonly CalendarMeetChannelOption[],
): CalendarMeetChannelOption[] {
  return [...channels]
    .filter((channel) => channel.kind === "channel")
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
}

export type CalendarMeetChannelPage = {
  channels: CalendarMeetChannelOption[];
  /** Channels in all, this page's included. */
  total: number;
};

export type CalendarMeetChannelPageSource = (
  page: { position: number },
  opts?: CalendarMeetRequestOptions,
) => Promise<CalendarMeetChannelPage>;

export type CalendarMeetOperations = {
  roomStatus: (
    input: WgwMeetRoomStatusRequest,
    opts?: CalendarMeetRequestOptions,
  ) => Promise<WgwMeetRoomStatusResponse>;
  reserveRoom?: (
    input: WgwMeetReserveRoomRequest,
    opts?: CalendarMeetRequestOptions,
  ) => Promise<WgwMeetRoomStatusResponse>;
  patchRoomExpiresAt?: (
    input: WgwMeetPatchRoomRequest,
    opts?: CalendarMeetRequestOptions,
  ) => Promise<WgwMeetRoomStatusResponse>;
  /**
   * One page of chat channels for the event-form picker, in name order, and how many
   * there are (`calendarMeetPickerChannels` keeps `#` only). Paging rule #3134.
   */
  listChannels?: CalendarMeetChannelPageSource;
};

export function isMeetRoomCode(value: string): boolean {
  return MEET_ROOM_CODE_PATTERN.test(value.trim().toLowerCase());
}

export function isMeetChatRoomId(value: string): boolean {
  return MEET_CHAT_ROOM_PATTERN.test(value.trim().toLowerCase());
}

/** Parsed `origin` only. Rejects on parse failure. */
export function parsedOrigin(url: string): string | null {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

export function isHttpUrl(value: string): boolean {
  return parsedOrigin(value) !== null;
}

function normalizeMeetJoinPath(pathname: string): string {
  return `/${pathname.replace(/^\/+|\/+$/g, "")}`;
}

/**
 * Meet invite from any http(s) or same-app relative URL. Host is ignored so
 * `localhost` vs `127.0.0.1` stored links still stay in the Meet app.
 */
export function parseMeetInvitePath(
  href: string,
): { room: string; roomKind: CalendarMeetRoomKind } | null {
  const trimmed = href.trim();
  if (!trimmed) return null;
  let url: URL;
  try {
    url = trimmed.startsWith("/") ? new URL(trimmed, "https://meet.local") : new URL(trimmed);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  const path = normalizeMeetJoinPath(url.pathname);
  const channelId = meetChannelIdFromPathname(path);
  if (channelId) return { room: channelId.toLowerCase(), roomKind: "channel" };
  const meetingId = meetMeetingIdFromPathname(path);
  if (meetingId) {
    return {
      room: meetingId.toLowerCase(),
      roomKind: isMeetRoomCode(meetingId) ? "code" : "meeting",
    };
  }
  if (MEET_JOIN_PATHS.has(path)) {
    const room = (url.searchParams.get("room") ?? "").trim().toLowerCase();
    if (isMeetRoomCode(room)) return { room, roomKind: "code" };
    if (isMeetChatRoomId(room)) return { room, roomKind: "channel" };
    return null;
  }
  return null;
}

/**
 * Complete same-origin guest/join URL → `{ kind: "wgw" }`.
 * Other valid http(s) → `{ kind: "https" }`.
 * Incomplete WGW-looking values and non-http(s) → `null`.
 * Origin equality only — no `includes` / `startsWith`.
 */
export function parseCalendarMeetHref(
  href: string,
  workspaceOrigin: string,
): ParsedCalendarMeetHref | null {
  const trimmed = href.trim();
  if (!trimmed) return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    // Sidebar/calendar join hrefs are same-origin paths (`/meet?room=`, `/meet/meetings/{id}`).
    if (!trimmed.startsWith("/") || !workspaceOrigin) return null;
    try {
      parsed = new URL(trimmed, workspaceOrigin);
    } catch {
      return null;
    }
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;

  const configured = parsedOrigin(workspaceOrigin);
  const hrefOrigin = parsed.origin;
  if (configured && hrefOrigin === configured) {
    const path = normalizeMeetJoinPath(parsed.pathname);
    const channelId = meetChannelIdFromPathname(path);
    if (channelId) {
      return { kind: "wgw", href: trimmed, room: channelId.toLowerCase(), roomKind: "channel" };
    }
    const meetingId = meetMeetingIdFromPathname(path);
    if (meetingId) {
      return {
        kind: "wgw",
        href: trimmed,
        room: meetingId.toLowerCase(),
        roomKind: isMeetRoomCode(meetingId) ? "code" : "meeting",
      };
    }
    if (MEET_JOIN_PATHS.has(path)) {
      const room = (parsed.searchParams.get("room") ?? "").trim().toLowerCase();
      if (isMeetRoomCode(room)) {
        return { kind: "wgw", href: trimmed, room, roomKind: "code" };
      }
      if (isMeetChatRoomId(room)) {
        return { kind: "wgw", href: trimmed, room, roomKind: "channel" };
      }
      return null;
    }
  }

  return { kind: "https", href: trimmed };
}

export function meetingUrlFromLinks(links: unknown): string {
  if (!links || typeof links !== "object") return "";
  const map = links as Record<string, unknown>;
  const preferred = map[CALENDAR_MEET_LINK_KEY];
  const preferredHref = linkHref(preferred);
  if (preferredHref) return preferredHref;
  for (const value of Object.values(map)) {
    const href = linkHref(value);
    if (href) return href;
  }
  return "";
}

function linkHref(value: unknown): string {
  if (!value || typeof value !== "object") return "";
  const href = (value as { href?: unknown }).href;
  return typeof href === "string" ? href.trim() : "";
}

/**
 * A location that is only an http(s) URL counts as a meeting link (imported invites often put
 * the call there). Display only: nothing is written back to the event, and a place name stays
 * a location.
 */
export function meetingHrefFromLocation(location: string | undefined): string {
  const trimmed = location?.trim() ?? "";
  return /^https?:\/\/\S+$/i.test(trimmed) && isHttpUrl(trimmed) ? trimmed : "";
}

/** The dedicated meeting link, else an http(s) URL in the location. */
export function effectiveMeetingUrl(meetingUrl: string, location: string | undefined): string {
  return meetingUrl.trim() || meetingHrefFromLocation(location);
}

export function linksFromMeetingUrl(
  href: string | undefined,
): Record<string, JSCalendarLink> | undefined {
  const trimmed = href?.trim() ?? "";
  if (!trimmed || !isHttpUrl(trimmed)) return undefined;
  return {
    [CALENDAR_MEET_LINK_KEY]: {
      "@type": "Link",
      href: trimmed,
      rel: "describedby",
    },
  };
}

export function calendarMeetOwnerPrincipal(
  calendar: Pick<CalendarInfo, "scope" | "groupSlug"> | undefined,
  username: string | undefined,
): string | null {
  if (calendar?.scope === "group") {
    const slug = calendar.groupSlug?.trim();
    if (slug) return `groups/${slug}`;
  }
  const handle = username?.trim();
  return handle ? meetActorPrincipal(handle) : null;
}

export function meetDraftExpiresAt(nowMs: number = Date.now()): string {
  return new Date(nowMs + MEET_DRAFT_TTL_MS).toISOString();
}

export function meetRemoveExpiresAt(nowMs: number = Date.now()): string {
  return meetDraftExpiresAt(nowMs);
}

export function meetEventExpiresAt(endMs: number): string {
  return new Date(endMs + MEET_EVENT_TTL_MS).toISOString();
}

export function resolveMeetReserveExpiresAt(
  scope: CalendarMeetReserveScope,
  eventEndMs?: number,
): string | null {
  if (scope === "series" || scope === "thisAndFuture") return null;
  if (eventEndMs == null) return meetDraftExpiresAt();
  return meetEventExpiresAt(eventEndMs);
}

export function resolveCalendarMeetReserveScope(input: {
  recurrencePreset: string;
  recurrenceId?: string;
  recurrenceSaveScope?: "thisInstance" | "thisAndFuture";
}): CalendarMeetReserveScope {
  if (input.recurrenceSaveScope === "thisInstance") return "thisInstance";
  if (input.recurrenceSaveScope === "thisAndFuture") return "thisAndFuture";
  if (input.recurrenceId) return "thisAndFuture";
  if (input.recurrencePreset !== "none") return "series";
  return "single";
}

export function formEventEndMs(form: {
  allDay: boolean;
  endDate: string;
  endTime: string;
  timeZone: string | null;
}): number | undefined {
  try {
    const end = form.allDay
      ? Temporal.PlainDateTime.from(`${form.endDate}T00:00:00`).add({ days: 1 })
      : Temporal.PlainDateTime.from(`${form.endDate}T${form.endTime}:00`);
    const timeZone = form.timeZone?.trim() || Temporal.Now.timeZoneId();
    return end.toZonedDateTime(timeZone).epochMilliseconds;
  } catch {
    return undefined;
  }
}

export function meetingUrlFromCalendarEvent(
  event: {
    links?: unknown;
    recurrenceOverrides?: Record<string, unknown> | null;
  },
  recurrenceId?: string,
): string {
  if (recurrenceId) {
    const overrides = event.recurrenceOverrides ?? {};
    const patch = overrides[recurrenceId];
    if (patch && typeof patch === "object" && "links" in patch) {
      return meetingUrlFromLinks((patch as { links?: unknown }).links);
    }
  }
  return meetingUrlFromLinks(event.links);
}

/**
 * Reserve-managed ad-hoc room code only. Channel rooms are excluded on
 * purpose: they are persistent and must never be expired/re-reserved by the
 * event form's reservation lifecycle.
 */
export function roomCodeFromMeetingUrl(href: string, workspaceOrigin: string): string | undefined {
  const parsed = parseCalendarMeetHref(href, workspaceOrigin);
  return parsed?.kind === "wgw" && parsed.roomKind === "code" ? parsed.room : undefined;
}

/**
 * URL Calendar Join opens — the unified invite path (no `/guest` segment).
 * Legacy `/meet/guest` and `/meet/join` hrefs normalize to `/meet/meetings/{id}`
 * or `/meet/channels/{id}`. External https stays as-is.
 */
export function calendarMeetJoinHref(href: string, workspaceOrigin: string): string | null {
  const invite = parseMeetInvitePath(href);
  if (invite) {
    if (invite.roomKind === "channel") {
      return `/meet/channels/${encodeURIComponent(meetPublicChannelId(invite.room))}`;
    }
    return `/meet/meetings/${encodeURIComponent(invite.room)}`;
  }
  const parsed = parseCalendarMeetHref(href, workspaceOrigin);
  if (!parsed) return null;
  return parsed.kind === "https" ? parsed.href : null;
}

/**
 * Call room for a chat channel: meeting-kind channels use their
 * `guestRoomCode`, plain channels use the channel id lowercased (the Meet
 * room convention for in-channel calls).
 */
export function meetChannelCallRoom(
  channel: Pick<CalendarMeetChannelOption, "id" | "kind" | "guestRoomCode">,
): string {
  const guestRoom = channel.guestRoomCode?.trim();
  if (channel.kind === "meeting" && guestRoom) return guestRoom.toLowerCase();
  const id = channel.id.trim().toLowerCase();
  // New meetings are stored as `chat-{code}`. Members and guests must share
  // that code even when the client has not copied `guestRoomCode` yet.
  if (channel.kind === "meeting" && id.startsWith("chat-")) {
    const embedded = id.slice("chat-".length);
    if (isMeetRoomCode(embedded)) return embedded;
  }
  return id;
}

/**
 * Invite URL: channels use `/meet/channels/{slug}`. Ad-hoc meetings use
 * `/meet/meetings/{room code}`.
 */
export function meetChannelCallHref(
  channel: Pick<CalendarMeetChannelOption, "id" | "kind" | "guestRoomCode">,
  workspaceOrigin: string,
): string {
  return buildMeetCollectionInviteLink(channel, workspaceOrigin);
}

/** Same-tab for workspace Meet paths; new window only for external https. */
export function openCalendarMeetHref(href: string, workspaceOrigin: string): Window | null {
  const target = calendarMeetJoinHref(href, workspaceOrigin);
  if (!target) return null;
  if (target.startsWith("/meet/")) {
    window.location.assign(target);
    return window;
  }
  return window.open(target, "_blank", "noopener,noreferrer");
}
