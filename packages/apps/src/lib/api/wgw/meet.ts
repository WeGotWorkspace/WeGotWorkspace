/**
 * Meet app HTTP client (`/api/v1/meetings/rooms`, `/api/v1/rooms/{roomId}/*`).
 */
import { apiErrorText } from "@/lib/api/wgw/error-text";
import { WgwRequestError } from "@/lib/api/wgw/request-error";
import {
  wgwApiBaseUrl,
  wgwEnsureFreshAccessToken,
  wgwFetch,
  wgwFetchPrincipal,
} from "@/lib/api/wgw/http";
import { fallbackRtcSettings, fetchRtcSettings } from "@/lib/api/wgw/rtc";
import type { HttpSignalingFetch } from "@/lib/rtc/signaling/http-client";
import { workspaceUserInitials } from "@/lib/workspace/workspace-session";
import type {
  WgwMeetJoinResponse,
  WgwMeetPollRequest,
  WgwMeetPollResponse,
  WgwMeetRoomStatusResponse,
  WgwMeetSendResponse,
} from "@/lib/api/wgw/types";
import type { MeetAPIOperations, MeetAppBootstrap } from "@/lib/models/meet-types";

async function readApiError(res: Response, fallback: string): Promise<string> {
  try {
    const message = apiErrorText(await res.json());
    if (message !== null) {
      return message;
    }
  } catch {
    // Fall back to plain text body if JSON parsing fails.
  }
  try {
    const text = await res.text();
    if (text.trim() !== "") return text.trim();
  } catch {
    // Ignore body read failures.
  }
  return fallback;
}

function roomPath(roomId: string, suffix: string): string {
  return `/rooms/${encodeURIComponent(roomId)}${suffix}`;
}

async function wgwMeetJson<T>(
  path: string,
  init: RequestInit,
  fallback: string,
  fetchImpl: typeof wgwFetch | HttpSignalingFetch = wgwFetch,
): Promise<T> {
  const res = await fetchImpl(path, init);
  if (!res.ok) {
    throw new WgwRequestError(await readApiError(res, fallback), res.status);
  }
  return (await res.json()) as T;
}

/** A call that answers 204 No Content: only the status matters. */
async function wgwMeetNoContent(
  path: string,
  init: RequestInit,
  fallback: string,
  fetchImpl: typeof wgwFetch | HttpSignalingFetch = wgwFetch,
): Promise<void> {
  const res = await fetchImpl(path, init);
  if (!res.ok) {
    throw new WgwRequestError(await readApiError(res, fallback), res.status);
  }
}

async function guestFetch(path: string, init: RequestInit): Promise<Response> {
  const base = wgwApiBaseUrl();
  const normalized = path.startsWith("/") ? path : `/${path}`;
  return fetch(`${base}${normalized}`, init);
}

/** Unauthenticated fetch for guest meet signaling (join/poll/send/leave). */
export function createWgwMeetGuestSignalingFetch(): HttpSignalingFetch {
  return (url, init) => {
    const base = wgwApiBaseUrl();
    const path = url.startsWith(base) ? url.slice(base.length) : url;
    const normalized = path.startsWith("/") ? path : `/${path}`;
    return fetch(`${base}${normalized}`, init);
  };
}

export async function fetchMeetLiveBootstrap(): Promise<MeetAppBootstrap> {
  const bearerToken = (await wgwEnsureFreshAccessToken()) ?? undefined;
  const [session, rtc] = await Promise.all([
    wgwFetchPrincipal(),
    fetchRtcSettings({ bearerToken, channel: "meet", room: "bootstrap" }),
  ]);
  return {
    session,
    data: {
      defaultDisplayName: session.user.displayName || session.user.username || "Guest",
      rtc,
    },
  };
}

export async function fetchMeetGuestBootstrap(): Promise<MeetAppBootstrap> {
  // A guest bootstrap has no bearer and no session key yet, so the configuration
  // endpoint can only answer 401 (#1219). Real settings arrive at join, through
  // `rtcSettings` on the guest operations.
  const rtc = fallbackRtcSettings();
  return {
    session: {
      user: {
        displayName: "Guest",
        initials: workspaceUserInitials({ displayName: "Guest" }),
      },
      viewerInboxLabel: "guest",
    },
    data: {
      defaultDisplayName: "Guest",
      rtc,
    },
  };
}

function readRoomStatus(body: unknown): WgwMeetRoomStatusResponse {
  const payload = body && typeof body === "object" ? (body as Record<string, unknown>) : {};
  return {
    reserved: payload.reserved === true,
    active: payload.active === true,
    ownerPrincipal: typeof payload.ownerPrincipal === "string" ? payload.ownerPrincipal : undefined,
    createdBy: typeof payload.createdBy === "string" ? payload.createdBy : undefined,
    expiresAt:
      payload.expiresAt === null
        ? null
        : typeof payload.expiresAt === "string"
          ? payload.expiresAt
          : undefined,
  };
}

function createMeetOperations(fetchImpl: typeof wgwFetch | HttpSignalingFetch): MeetAPIOperations {
  return {
    roomStatus: async (input, opts) => {
      const path = `/meetings/rooms/${encodeURIComponent(input.room)}`;
      const res = await fetchImpl(path, { method: "GET", signal: opts?.signal });
      if (res.status === 404) {
        return { reserved: false, active: false };
      }
      if (!res.ok) {
        throw new WgwRequestError(await readApiError(res, `GET ${path} failed`), res.status);
      }
      return readRoomStatus(await res.json());
    },
    reserveRoom: async (input, opts) => {
      const path = "/meetings/rooms";
      const body: Record<string, unknown> = {
        room: input.room,
        ownerPrincipal: input.ownerPrincipal,
      };
      if (input.expiresAt !== undefined) {
        body.expiresAt = input.expiresAt;
      }
      const created = await wgwMeetJson<unknown>(
        path,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
          signal: opts?.signal,
        },
        `POST ${path} failed`,
        fetchImpl,
      );
      return readRoomStatus(created);
    },
    patchRoomExpiresAt: async (input, opts) => {
      const path = `/meetings/rooms/${encodeURIComponent(input.room)}`;
      const updated = await wgwMeetJson<unknown>(
        path,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ expiresAt: input.expiresAt }),
          signal: opts?.signal,
        },
        `PATCH ${path} failed`,
        fetchImpl,
      );
      return readRoomStatus(updated);
    },
    join: async (input, opts) =>
      wgwMeetJson<WgwMeetJoinResponse>(
        roomPath(input.room, "/participants"),
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(input),
          signal: opts?.signal,
        },
        `POST ${roomPath(input.room, "/participants")} failed`,
        fetchImpl,
      ),
    poll: async (input, opts) => {
      const params = new URLSearchParams();
      params.set("peerId", input.peerId);
      const since = (input as WgwMeetPollRequest & { since?: number }).since;
      if (since !== undefined) params.set("since", String(since));
      if (input.sessionKey) params.set("sessionKey", input.sessionKey);
      const path = `${roomPath(input.room, "/events")}?${params.toString()}`;
      return wgwMeetJson<WgwMeetPollResponse>(
        path,
        { method: "GET", signal: opts?.signal },
        `GET ${path} failed`,
        fetchImpl,
      );
    },
    send: async (input, opts) =>
      wgwMeetJson<WgwMeetSendResponse>(
        roomPath(input.room, "/events"),
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(input),
          signal: opts?.signal,
        },
        `POST ${roomPath(input.room, "/events")} failed`,
        fetchImpl,
      ),
    leave: async (input, opts) =>
      wgwMeetNoContent(
        roomPath(input.room, `/participants/${encodeURIComponent(input.peerId)}`),
        {
          method: "DELETE",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            room: input.room,
            peerId: input.peerId,
            sessionKey: input.sessionKey,
          }),
          signal: opts?.signal,
        },
        `DELETE ${roomPath(input.room, `/participants/${input.peerId}`)} failed`,
        fetchImpl,
      ),
    chat: async (input, opts) =>
      wgwMeetNoContent(
        roomPath(input.room, "/messages"),
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(input),
          signal: opts?.signal,
        },
        `POST ${roomPath(input.room, "/messages")} failed`,
        fetchImpl,
      ),
  };
}

export function createWgwMeetOperations(): MeetAPIOperations {
  return createMeetOperations(wgwFetch);
}

export function createWgwMeetGuestOperations(): MeetAPIOperations {
  return {
    ...createMeetOperations(guestFetch),
    guestSignalingFetch: createWgwMeetGuestSignalingFetch,
    rtcSettings: ({ room, sessionKey }) => fetchRtcSettings({ channel: "meet", room, sessionKey }),
  };
}

export { fetchRtcSettings } from "@/lib/api/wgw/rtc";
