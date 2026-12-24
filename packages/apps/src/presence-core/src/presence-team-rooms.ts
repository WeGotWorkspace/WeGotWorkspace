import {
  wgwApiBaseUrl,
  wgwCurrentAccessToken,
  wgwSettingsStateRead,
  wgwSignedInUsername,
} from "@/lib/api/wgw/http";
import { fallbackRtcSettings, fetchRtcSettings } from "@/lib/api/wgw/rtc";
import { createSharedAccountRead } from "@/lib/api/wgw/shared-account-read";
import { serverRtcDebugEnabled, setRtcDebugEnabled } from "@/lib/rtc/debug";
import { resolveRoomId } from "@/lib/rtc/room-id";
import type { RtcSettings } from "@/lib/rtc/types";
import { presenceGroupRoom } from "@/presence-core/src/presence-types";

const GROUP_PRINCIPAL_PREFIX = "principals/groups/";

/** Re-read the Team list at most this often from the slow timer (#1921). */
export const TEAM_CHECK_INTERVAL_MS = 5 * 60_000;

/** Event-driven checks (tab shown, back online, a room refused us) wait at least this long. */
export const TEAM_CHECK_MIN_GAP_MS = 10_000;

/** Presence room tokens for the Teams in a `settings/state` answer, sorted. */
export function teamRoomsFromSettingsState(state: unknown): string[] {
  const groups = (state as { groups?: unknown } | null)?.groups;
  if (!Array.isArray(groups)) return [];
  const rooms = new Set<string>();
  for (const group of groups) {
    const id = (group as { id?: unknown } | null)?.id;
    if (typeof id !== "string" || !id.startsWith(GROUP_PRINCIPAL_PREFIX)) continue;
    const slug = id.slice(GROUP_PRINCIPAL_PREFIX.length);
    if (slug) rooms.add(presenceGroupRoom(slug));
  }
  return [...rooms].sort();
}

/** The caller's own Teams as presence rooms. Throws when the API cannot be reached. */
export async function fetchOwnTeamRooms(): Promise<string[]> {
  const read = await wgwSettingsStateRead.read();
  if (!read.ok) throw new Error(`GET /settings/state failed (${read.status})`);
  return teamRoomsFromSettingsState(read.json);
}

/** The room the shared read asks through; set by the caller just before it reads. */
let askThroughRoom = "";

/**
 * RTC settings are the same for every room: one read per browser, not one per tab. Only an
 * answer from the server is kept; a failure (or the fallback defaults) is asked again later.
 * The admin's debug switch travels with the answer, so a tab that did not ask still follows it.
 */
const teamRoomRtcRead = createSharedAccountRead({
  name: "team-room-rtc",
  identity: () => wgwSignedInUsername(),
  load: async () => {
    const roomId = resolveRoomId("principal", askThroughRoom);
    const settings = await fetchRtcSettings({
      url: `${wgwApiBaseUrl()}/rooms/${encodeURIComponent(roomId)}/configuration`,
      bearerToken: wgwCurrentAccessToken() ?? undefined,
    });
    if (settings.source !== "server") return { ok: false, status: 0 };
    return { ok: true, status: 200, json: { settings, debug: serverRtcDebugEnabled() } };
  },
});

/** Ask through a room the caller may use. */
export async function fetchTeamRoomRtcSettings(room: string): Promise<RtcSettings> {
  askThroughRoom = room;
  const result = await teamRoomRtcRead.read();
  if (!result.ok) return fallbackRtcSettings();
  setRtcDebugEnabled(result.json.debug === true);
  return result.json.settings as RtcSettings;
}

export function resetTeamRoomRtcReadForTests(): void {
  teamRoomRtcRead.resetForTests();
}
