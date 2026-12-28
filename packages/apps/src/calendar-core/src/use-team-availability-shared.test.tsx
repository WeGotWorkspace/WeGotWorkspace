import "fake-indexeddb/auto";
import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  useTeamAvailability,
  type TeamAvailabilitySource,
} from "@/calendar-core/src/use-team-availability";
import { CALENDAR_VIEW_PREFS_STORAGE_KEY } from "@/calendar-core/src/calendar-view-prefs";
import { setDeviceProfile } from "@/lib/offline/core/storage-policy";
import {
  durableOfflineDbForAccount,
  offlineAccountKeyFromUsername,
} from "@/lib/offline/core/offline-db";
import { wipeAllMemory } from "@/lib/offline/core/memory-offline-data";
import type { JmapTeamMemberGetAvailabilityArgs } from "@/lib/jmap-client/availability/types";

const viewer = "viewer";
// Wednesday 11 Nov 2026, 08:00 UTC.
const NOW = Date.parse("2026-11-11T08:00:00Z");

function fakeSource() {
  return {
    getTeamMembers: vi.fn(async () => ({
      state: "s1",
      list: [{ id: "alice", name: "Alice", isSelf: false, version: "v1" }],
      notFound: [],
    })),
    getAvailability: vi.fn(async (args: JmapTeamMemberGetAvailabilityArgs) => ({
      list: args.ids.map((id) => ({
        id,
        complete: true,
        periods: [
          {
            start: args.utcStart.replace("T00:00:00Z", "T09:00:00"),
            timeZone: "Europe/Amsterdam",
            duration: "PT1H",
            showWithoutTime: false,
          },
        ],
      })),
      notFound: [],
    })),
  } satisfies TeamAvailabilitySource;
}

function renderShared(source: TeamAvailabilitySource) {
  return renderHook(() =>
    useTeamAvailability({
      source,
      viewer,
      view: "week",
      anchor: "2026-11-11",
      online: true,
      now: () => NOW,
      pushHub: null,
      teamSlug: null,
    }),
  );
}

async function durableAvailabilityRows(): Promise<number> {
  const db = durableOfflineDbForAccount(offlineAccountKeyFromUsername(viewer));
  return db.table("calendars_availability").count();
}

describe("useTeamAvailability on a shared device (#2642)", () => {
  beforeEach(async () => {
    window.localStorage.clear();
    await wipeAllMemory();
    setDeviceProfile("shared");
  });

  it("paints busy blocks fetched after the in-memory cache was wiped under it", async () => {
    // The "Shared device" answer wipes every in-memory database while the Calendar is open:
    // the hook still holds the team list, but the cache no longer does.
    const source = fakeSource();
    const { result } = renderShared(source);
    await waitFor(() => expect(result.current.members).not.toBeNull());
    await act(() => wipeAllMemory());

    act(() => result.current.toggleShown("alice"));

    await waitFor(() => expect(source.getAvailability).toHaveBeenCalled());
    await waitFor(() => expect(result.current.overlayEvents.size).toBeGreaterThan(0));
    expect(result.current.periodsByUser.get("alice")).toHaveLength(1);
    expect(await durableAvailabilityRows()).toBe(0);
  });

  it("paints busy blocks on a fresh shared sign-in, and keeps nothing on disk", async () => {
    window.localStorage.setItem(
      CALENDAR_VIEW_PREFS_STORAGE_KEY,
      JSON.stringify({ shownAvailabilityIds: ["alice"] }),
    );
    const source = fakeSource();
    const { result } = renderShared(source);
    await waitFor(() => expect(result.current.overlayEvents.size).toBeGreaterThan(0));
    expect(await durableAvailabilityRows()).toBe(0);
  });
});
