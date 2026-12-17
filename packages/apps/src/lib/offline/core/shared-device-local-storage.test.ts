// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";

import { DOCS_SCROLL_STORAGE_KEY, writeDocsScroll } from "@/lib/docs-scroll-memory";
import { rememberOfflineUsername } from "@/lib/offline/core/offline-account";
import {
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
});
