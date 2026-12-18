/**
 * @vitest-environment jsdom
 */
import { act, render, waitFor } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fetchRtcSettings } from "@/lib/api/wgw/rtc";
import { resetTeamRoomRtcReadForTests } from "@/presence-core/src/presence-team-rooms";
import { PresenceProvider } from "@/presence-core/src/presence-provider";
import { createPresenceStore } from "@/presence-core/src/presence-store";
import { PRESENCE_BOOT_RETRY_DELAYS_MS } from "@/presence-core/src/presence-types";

const settingsState = vi.hoisted(() => ({
  groups: [{ id: "principals/groups/design", displayName: "Design" }] as {
    id: string;
    displayName: string;
  }[],
}));

vi.mock("@/lib/api/wgw/http", () => ({
  wgwApiBaseUrl: () => "/api/v1",
  wgwCurrentAccessToken: () => "member-token",
  wgwSignedInUsername: () => "member",
  wgwHasAuthenticatedSession: () => true,
  wgwIsGuestSession: () => false,
  wgwFetchPrincipal: vi.fn(async () => ({
    user: { username: "member", displayName: "Member" },
  })),
  wgwSettingsStateRead: {
    read: vi.fn(async () => ({
      ok: true,
      status: 200,
      json: { groups: settingsState.groups },
    })),
  },
}));

const SERVER_SETTINGS = {
  stunUrls: "stun:example.test:3478",
  turnAvailable: true,
  forceRelay: false,
  source: "server" as const,
};

// One window: the lock has nobody to wait for, and its settle delay would only slow the tests.
vi.mock("@/lib/cross-tab/cross-tab-lock", () => ({
  withCrossTabLock: (_name: string, task: (context: { signal: AbortSignal }) => unknown) =>
    task({ signal: new AbortController().signal }),
}));

vi.mock("@/lib/api/wgw/rtc", () => ({
  fetchRtcSettings: vi.fn(async () => SERVER_SETTINGS),
  fallbackRtcSettings: () => ({ stunUrls: "", turnAvailable: false, forceRelay: false }),
}));

vi.mock("@/presence-core/src/presence-rtc-session", () => ({
  createPresenceRtcSession: vi.fn(() => ({})),
}));

// No Projects here: the Project rooms (#2841) have their own tests.
vi.mock("@/presence-core/src/project-room-tracker", () => ({
  ProjectRoomTracker: class {
    start() {}
    stop() {}
    setTeamRooms() {}
    rooms() {
      return [];
    }
    refused() {}
    route = (_envelope: unknown, rooms: readonly string[]) => [...rooms];
    acceptEnvelope = () => true;
  },
}));

vi.mock("@/presence-core/src/presence-store", () => ({
  createPresenceStore: vi.fn(() => ({
    start: vi.fn(),
    stop: vi.fn(async () => undefined),
    meshLeader: true,
  })),
}));

const rtcSettings = vi.mocked(fetchRtcSettings);
const storeFactory = vi.mocked(createPresenceStore);

function renderProvider() {
  return render(createElement(PresenceProvider, null, createElement("div")));
}

function setBrowserOnline(online: boolean) {
  Object.defineProperty(window.navigator, "onLine", { configurable: true, value: online });
}

/** Lets pending promise callbacks (and an unhandled rejection) settle. */
async function flush() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

afterEach(() => {
  vi.clearAllMocks();
  vi.useRealTimers();
  rtcSettings.mockImplementation(async () => SERVER_SETTINGS);
  setBrowserOnline(true);
});

describe("PresenceProvider", () => {
  beforeEach(() => {
    window.localStorage.clear();
    resetTeamRoomRtcReadForTests();
  });

  it("fetches ICE settings through an own Team room with the member bearer token", async () => {
    renderProvider();

    await waitFor(() => {
      expect(fetchRtcSettings).toHaveBeenCalledWith({
        url: "/api/v1/rooms/p_groups.design/configuration",
        bearerToken: "member-token",
      });
    });
    await waitFor(() => {
      expect(storeFactory.mock.results[0]?.value.start).toHaveBeenCalledWith({
        username: "member",
        displayName: "Member",
      });
    });
  });

  it("never asks for the old workspace room", async () => {
    const view = renderProvider();
    await waitFor(() => expect(storeFactory).toHaveBeenCalledTimes(1));

    const urls = rtcSettings.mock.calls.map(([options]) => options?.url ?? "");
    expect(urls.some((url) => url.includes("p_workspace"))).toBe(false);
    view.unmount();
  });

  it("starts presence without RTC settings for a user in no Team", async () => {
    settingsState.groups = [];
    const view = renderProvider();

    await waitFor(() => expect(storeFactory).toHaveBeenCalledTimes(1));
    expect(rtcSettings).not.toHaveBeenCalled();
    settingsState.groups = [{ id: "principals/groups/design", displayName: "Design" }];
    view.unmount();
  });

  describe("offline start (#1832)", () => {
    const unhandled: unknown[] = [];
    const recordUnhandled = (reason: unknown) => {
      unhandled.push(reason);
    };

    beforeEach(() => {
      unhandled.length = 0;
      process.on("unhandledRejection", recordUnhandled);
    });

    afterEach(() => {
      process.off("unhandledRejection", recordUnhandled);
    });

    it("does not leak the network error and starts presence on the online event", async () => {
      setBrowserOnline(false);
      rtcSettings.mockRejectedValueOnce(new TypeError("Failed to fetch"));

      const view = renderProvider();
      await flush();

      expect(rtcSettings).toHaveBeenCalledTimes(1);
      expect(storeFactory).not.toHaveBeenCalled();
      expect(unhandled).toEqual([]);

      setBrowserOnline(true);
      act(() => {
        window.dispatchEvent(new Event("online"));
      });

      await waitFor(() => {
        expect(storeFactory).toHaveBeenCalledTimes(1);
      });
      expect(rtcSettings).toHaveBeenCalledTimes(2);
      expect(storeFactory.mock.results[0]?.value.start).toHaveBeenCalledWith({
        username: "member",
        displayName: "Member",
      });
      expect(unhandled).toEqual([]);
      view.unmount();
    });

    it("waits for the online event instead of retrying while the browser is offline", async () => {
      vi.useFakeTimers();
      setBrowserOnline(false);
      rtcSettings.mockRejectedValue(new TypeError("Failed to fetch"));

      const view = renderProvider();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(120_000);
      });

      expect(rtcSettings).toHaveBeenCalledTimes(1);
      expect(storeFactory).not.toHaveBeenCalled();
      view.unmount();
    });

    it("keeps retrying at the last delay while the browser reports online", async () => {
      vi.useFakeTimers();
      rtcSettings.mockRejectedValue(new TypeError("Failed to fetch"));

      const view = renderProvider();
      const total = PRESENCE_BOOT_RETRY_DELAYS_MS.reduce((sum, delay) => sum + delay, 0);
      const lastDelay = PRESENCE_BOOT_RETRY_DELAYS_MS[PRESENCE_BOOT_RETRY_DELAYS_MS.length - 1];
      await act(async () => {
        await vi.advanceTimersByTimeAsync(total);
      });

      expect(rtcSettings).toHaveBeenCalledTimes(1 + PRESENCE_BOOT_RETRY_DELAYS_MS.length);
      expect(storeFactory).not.toHaveBeenCalled();

      await act(async () => {
        await vi.advanceTimersByTimeAsync(lastDelay);
      });
      expect(rtcSettings).toHaveBeenCalledTimes(2 + PRESENCE_BOOT_RETRY_DELAYS_MS.length);
      expect(storeFactory).not.toHaveBeenCalled();

      rtcSettings.mockImplementation(async () => SERVER_SETTINGS);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(lastDelay);
      });
      expect(storeFactory).toHaveBeenCalledTimes(1);
      expect(unhandled).toEqual([]);
      view.unmount();
    });

    it("stops retrying after unmount", async () => {
      vi.useFakeTimers();
      rtcSettings.mockRejectedValue(new TypeError("Failed to fetch"));

      const view = renderProvider();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      view.unmount();
      window.dispatchEvent(new Event("online"));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(120_000);
      });

      expect(rtcSettings).toHaveBeenCalledTimes(1);
      expect(storeFactory).not.toHaveBeenCalled();
    });
  });
});
