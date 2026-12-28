// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";

import { DOCS_SCROLL_STORAGE_KEY, writeDocsScroll } from "@/lib/docs-scroll-memory";
import { writeCalendarDisplayPrefs } from "@/lib/calendar-display-prefs";
import { PROJECT_FILTER_STORAGE_KEY, writeProjectFilter } from "@/lib/projects/project-filter";
import { tasksViewPrefs } from "@/tasks-core/src/tasks-view-prefs";
import { createIdListStore, browserStorage } from "@/notifications-core/src/id-list-store";
import { registerPushHeartbeatPeer } from "@/lib/rtc/session/push-heartbeat-peers";
import { holdOpenChannel, OPEN_CHANNELS_STORAGE_KEY } from "@/lib/presence/project-room-views";
import { rememberOfflineUsername } from "@/lib/offline/core/offline-account";
import {
  installSharedDeviceSweep,
  isKeptOnSharedDevice,
  sharedDeviceSignedOut,
  wipeSharedDeviceLocalStorage,
} from "@/lib/offline/core/shared-device-local-storage";

afterEach(() => localStorage.clear());

describe("wipeSharedDeviceLocalStorage", () => {
  it("keeps only the allowlisted keys", () => {
    const kept = ["wgw.device.storagePolicy", "wgw.theme", "wgw.dev.meetStatsBeacon"];
    const gone = [
      "wgw.ui.calendar.viewPrefs",
      "wgw.ui.docs.scroll",
      "wgw.ui.sheets.filters",
      "wgw.ui.projectFilter",
      "wgw.ui.tasks.viewPrefs",
      "wgw.offline.lastUsername",
      "wgw.app-rail.last-locations",
      "some-future-key",
    ];
    for (const key of [...kept, ...gone]) localStorage.setItem(key, "x");
    wipeSharedDeviceLocalStorage();
    expect(Object.keys(localStorage).sort()).toEqual([...kept].sort());
  });

  it("keeps the session keys when a forced clear runs, and still removes everything else", () => {
    localStorage.setItem("wgw.api.access_token", "token");
    localStorage.setItem("wgw.api.refresh_token", "refresh");
    localStorage.setItem("wgw.ui.docs.scroll", "{}");
    wipeSharedDeviceLocalStorage(localStorage, { keepSession: true });
    expect(localStorage.getItem("wgw.api.access_token")).toBe("token");
    expect(localStorage.getItem("wgw.api.refresh_token")).toBe("refresh");
    expect(localStorage.getItem("wgw.ui.docs.scroll")).toBeNull();
    wipeSharedDeviceLocalStorage(localStorage);
    expect(localStorage.getItem("wgw.api.access_token")).toBeNull();
  });

  it("names the kept keys exactly", () => {
    expect(isKeptOnSharedDevice("wgw.ui.calendar.viewPrefs")).toBe(false);
    expect(isKeptOnSharedDevice("wgw.theme")).toBe(true);
  });
});

describe("writes after sign-out on a shared device", () => {
  const SHARED = { version: 1, profile: "shared", modes: {}, budgets: {} };

  it("are refused once the logged-out marker is set, and allowed while signed in", () => {
    localStorage.setItem("wgw.device.storagePolicy", JSON.stringify(SHARED));
    expect(sharedDeviceSignedOut()).toBe(false);
    writeDocsScroll("/Docs/a.docx", 120);
    expect(localStorage.getItem(DOCS_SCROLL_STORAGE_KEY)).not.toBeNull();
    localStorage.removeItem(DOCS_SCROLL_STORAGE_KEY);

    localStorage.setItem("wgw.api.logged_out", "1");
    expect(sharedDeviceSignedOut()).toBe(true);
    writeDocsScroll("/Docs/a.docx", 120);
    rememberOfflineUsername("notes", "alice");
    expect(localStorage.getItem(DOCS_SCROLL_STORAGE_KEY)).toBeNull();
    expect(localStorage.getItem("wgw.offline.notes.username")).toBeNull();
  });

  it("stay allowed on an own device that is still signed in", () => {
    localStorage.setItem("wgw.device.storagePolicy", JSON.stringify({ ...SHARED, profile: "own" }));
    localStorage.setItem("wgw.api.logged_out", "1");
    writeDocsScroll("/Docs/a.docx", 120);
    expect(localStorage.getItem(DOCS_SCROLL_STORAGE_KEY)).not.toBeNull();
  });

  it("are refused after sign-out when the device has no profile", () => {
    localStorage.setItem("wgw.api.logged_out", "1");
    writeDocsScroll("/Docs/a.docx", 120);
    expect(localStorage.getItem(DOCS_SCROLL_STORAGE_KEY)).toBeNull();
  });

  it("does not keep the session debug ring", () => {
    expect(isKeptOnSharedDevice("wgw.api.session_debug")).toBe(false);
  });

  it("also refuse calendar display prefs, the Project filter and view prefs", () => {
    localStorage.setItem("wgw.device.storagePolicy", JSON.stringify(SHARED));
    localStorage.setItem("wgw.api.logged_out", "1");
    writeCalendarDisplayPrefs({} as never);
    writeProjectFilter("some-project" as never);
    tasksViewPrefs.patch({ hiddenTaskListIds: ["list-1"] } as never);
    expect(localStorage.getItem("wgw.ui.calendar.displayPrefs")).toBeNull();
    expect(localStorage.getItem(PROJECT_FILTER_STORAGE_KEY)).toBeNull();
    expect(localStorage.getItem("wgw.ui.tasks.viewPrefs")).toBeNull();
  });

  it("are not swept while the session is still open, so the sign-out can finish", () => {
    installSharedDeviceSweep(window);
    localStorage.setItem("wgw.device.storagePolicy", JSON.stringify(SHARED));
    localStorage.setItem("wgw.api.logged_out", "1");
    localStorage.setItem("wgw.api.access_token", "token");
    localStorage.setItem("wgw.api.session_kind", "member");
    localStorage.setItem("wgw.ui.docs.fonts", "{}");
    document.dispatchEvent(new Event("visibilitychange"));
    window.dispatchEvent(new Event("pagehide"));
    window.dispatchEvent(new StorageEvent("storage", { key: "wgw.api.logged_out", newValue: "1" }));
    expect(localStorage.getItem("wgw.api.access_token")).toBe("token");
    expect(localStorage.getItem("wgw.api.session_kind")).toBe("member");
    expect(localStorage.getItem("wgw.ui.docs.fonts")).toBe("{}");
  });

  it("are swept once the access token is gone, whatever wrote them", async () => {
    installSharedDeviceSweep(window);
    localStorage.setItem("wgw.device.storagePolicy", JSON.stringify(SHARED));
    localStorage.setItem("wgw.api.logged_out", "1");
    localStorage.setItem("wgw.ui.docs.fonts", "{}");
    window.dispatchEvent(
      new StorageEvent("storage", { key: "wgw.api.access_token", newValue: null }),
    );
    expect(localStorage.getItem("wgw.ui.docs.fonts")).toBeNull();
    localStorage.setItem("wgw.ui.sheets.size", "{}");
    window.dispatchEvent(new Event("pagehide"));
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(localStorage.getItem("wgw.ui.sheets.size")).toBeNull();
    expect(localStorage.getItem("wgw.device.storagePolicy")).not.toBeNull();
  });

  it("stop the heartbeat and open-channel writers after the sign-out", () => {
    localStorage.setItem("wgw.device.storagePolicy", JSON.stringify(SHARED));
    localStorage.setItem("wgw.api.logged_out", "1");
    const release = registerPushHeartbeatPeer("collab", "peer-1");
    const releaseChannel = holdOpenChannel("channel-1");
    const keys = Object.keys(localStorage);
    expect(keys.filter((key) => key.startsWith("wgw.rtc.pushPeers."))).toEqual([]);
    expect(keys.filter((key) => key.startsWith(OPEN_CHANNELS_STORAGE_KEY))).toEqual([]);
    release();
    releaseChannel();
  });

  it("keeps no notification ids from a signed-out call, not even when the write fails", () => {
    localStorage.setItem("wgw.device.storagePolicy", JSON.stringify(SHARED));
    const failing = {
      getItem: (key: string) => localStorage.getItem(key),
      setItem: () => {
        if (localStorage.getItem("wgw.api.logged_out") === "1") return;
        throw new Error("quota");
      },
    };
    const store = createIdListStore(failing, "wgw.offline.notifications.localAcked", 50);
    store.add(["old-1"]);
    localStorage.setItem("wgw.api.logged_out", "1");
    store.add(["while-out"]);
    localStorage.removeItem("wgw.api.logged_out");
    const working = createIdListStore(browserStorage(), "wgw.offline.notifications.localAcked", 50);
    working.add(["new-1"]);
    const stored = localStorage.getItem("wgw.offline.notifications.localAcked") ?? "";
    expect(stored).toContain("new-1");
    expect(stored).not.toContain("while-out");
    expect([...store.read()]).not.toContain("while-out");
  });
});
