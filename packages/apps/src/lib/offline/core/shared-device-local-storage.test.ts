// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";

import { DOCS_SCROLL_STORAGE_KEY, writeDocsScroll } from "@/lib/docs-scroll-memory";
import { writeCalendarDisplayPrefs } from "@/lib/calendar-display-prefs";
import { PROJECT_FILTER_STORAGE_KEY, writeProjectFilter } from "@/lib/projects/project-filter";
import { tasksViewPrefs } from "@/tasks-core/src/tasks-view-prefs";
import { createIdListStore, browserStorage } from "@/notifications-core/src/id-list-store";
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

  it("stay allowed on an own device after sign-out", () => {
    localStorage.setItem("wgw.api.logged_out", "1");
    writeDocsScroll("/Docs/a.docx", 120);
    expect(localStorage.getItem(DOCS_SCROLL_STORAGE_KEY)).not.toBeNull();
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

  it("are swept when the tab hides after the sign-out, whatever wrote them", async () => {
    installSharedDeviceSweep(window);
    localStorage.setItem("wgw.device.storagePolicy", JSON.stringify(SHARED));
    localStorage.setItem("wgw.api.logged_out", "1");
    localStorage.setItem("wgw.ui.docs.fonts", '{"a":1}');
    document.dispatchEvent(new Event("visibilitychange"));
    expect(localStorage.getItem("wgw.ui.docs.fonts")).toBeNull();
    localStorage.setItem("wgw.ui.sheets.size", "{}");
    window.dispatchEvent(new Event("pagehide"));
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(localStorage.getItem("wgw.ui.sheets.size")).toBeNull();
    expect(localStorage.getItem("wgw.device.storagePolicy")).not.toBeNull();
  });

  it("keeps no notification ids from a signed-out call, not even to write them at the next sign-in", () => {
    localStorage.setItem("wgw.device.storagePolicy", JSON.stringify(SHARED));
    const store = createIdListStore(browserStorage(), "wgw.offline.notifications.localAcked", 50);
    localStorage.setItem("wgw.api.logged_out", "1");
    store.add(["old-1"]);
    localStorage.removeItem("wgw.api.logged_out");
    store.add(["new-1"]);
    const stored = localStorage.getItem("wgw.offline.notifications.localAcked") ?? "";
    expect(stored).toContain("new-1");
    expect(stored).not.toContain("old-1");
  });
});
