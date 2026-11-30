// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  fetchTeamRoomRtcSettings,
  resetTeamRoomRtcReadForTests,
  teamRoomsFromSettingsState,
} from "@/presence-core/src/presence-team-rooms";
import { resetCrossTabLockForTests } from "@/lib/cross-tab/cross-tab-lock";

const fetchRtcSettings = vi.hoisted(() => vi.fn());
const identity = vi.hoisted(() => ({ who: "ada" as string | null }));

vi.mock("@/lib/api/wgw/rtc", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/wgw/rtc")>()),
  fetchRtcSettings,
}));
vi.mock("@/lib/api/wgw/http", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/wgw/http")>()),
  wgwSignedInUsername: () => identity.who,
}));

const server = { stunUrls: "stun:x", turnAvailable: true, forceRelay: false, source: "server" };

describe("fetchTeamRoomRtcSettings", () => {
  beforeEach(() => {
    fetchRtcSettings.mockReset();
    identity.who = "ada";
    window.localStorage.clear();
    resetCrossTabLockForTests();
    resetTeamRoomRtcReadForTests();
  });

  it("asks the server once for concurrent callers and keeps the answer", async () => {
    fetchRtcSettings.mockResolvedValue(server);
    const [a, b] = await Promise.all([
      fetchTeamRoomRtcSettings("groups.team"),
      fetchTeamRoomRtcSettings("groups.team"),
    ]);
    await fetchTeamRoomRtcSettings("groups.other");
    expect(a).toMatchObject({ stunUrls: "stun:x", turnAvailable: true });
    expect(b).toEqual(a);
    expect(fetchRtcSettings).toHaveBeenCalledTimes(1);
  });

  it("does not keep the fallback defaults, so the next caller asks again", async () => {
    fetchRtcSettings.mockResolvedValueOnce({ ...server, source: "fallback" });
    fetchRtcSettings.mockResolvedValueOnce(server);
    expect((await fetchTeamRoomRtcSettings("groups.team")).turnAvailable).toBe(false);
    expect((await fetchTeamRoomRtcSettings("groups.team")).turnAvailable).toBe(true);
    expect(fetchRtcSettings).toHaveBeenCalledTimes(2);
  });

  it("asks again for another account", async () => {
    fetchRtcSettings.mockResolvedValue(server);
    await fetchTeamRoomRtcSettings("groups.team");
    identity.who = "bob";
    await fetchTeamRoomRtcSettings("groups.team");
    expect(fetchRtcSettings).toHaveBeenCalledTimes(2);
  });
});

describe("teamRoomsFromSettingsState", () => {
  it("maps own Teams to sorted presence rooms", () => {
    expect(
      teamRoomsFromSettingsState({
        groups: [
          { id: "principals/groups/sales", displayName: "Sales" },
          { id: "principals/groups/design", displayName: "Design" },
          { id: "principals/groups/design", displayName: "Design" },
        ],
      }),
    ).toEqual(["groups.design", "groups.sales"]);
  });

  it("returns no rooms for a user in no Team or an unexpected answer", () => {
    expect(teamRoomsFromSettingsState({ groups: [] })).toEqual([]);
    expect(teamRoomsFromSettingsState({})).toEqual([]);
    expect(teamRoomsFromSettingsState(null)).toEqual([]);
    expect(
      teamRoomsFromSettingsState({ groups: [{ id: "principals/alice" }, { id: 4 }, null] }),
    ).toEqual([]);
  });
});
