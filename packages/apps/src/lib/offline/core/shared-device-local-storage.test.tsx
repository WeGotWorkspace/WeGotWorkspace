import { afterEach, describe, expect, it } from "vitest";

import {
  isKeptOnSharedDevice,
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
