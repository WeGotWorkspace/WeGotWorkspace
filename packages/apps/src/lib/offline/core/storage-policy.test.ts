/**
 * @vitest-environment jsdom
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  appForOfflineDomain,
  LEGACY_DEVICE_SETTINGS_KEY,
  readStoragePolicyState,
  setBodySyncBudget,
  setDeviceProfile,
  setStorageMode,
  STORAGE_POLICY_KEY,
  storagePolicy,
  subscribeStoragePolicy,
} from "@/lib/offline/core/storage-policy";
import {
  readOfflineDeviceContentSettings,
  writeOfflineDeviceContentSettings,
} from "@/lib/offline/core/offline-device-settings";

describe("storage policy", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("behaves as before on a device that was never asked: every app full, no profile", () => {
    for (const app of [
      "drive",
      "docs",
      "notes",
      "tasks",
      "contacts",
      "calendar",
      "chat",
    ] as const) {
      expect(storagePolicy(app)).toMatchObject({ mode: "full", profile: null });
    }
    expect(localStorage.getItem(STORAGE_POLICY_KEY)).toBeNull();
  });

  it("gives a shared device off everywhere, and lets one app override that", () => {
    setDeviceProfile("shared");
    expect(storagePolicy("notes").mode).toBe("off");
    setStorageMode("notes", "lean");
    expect(storagePolicy("notes").mode).toBe("lean");
    expect(storagePolicy("tasks").mode).toBe("off");
  });

  it("clears per-app overrides when the device question is answered again", () => {
    setStorageMode("notes", "off");
    setDeviceProfile("own");
    expect(storagePolicy("notes").mode).toBe("full");
  });

  it("keeps the policy under a prefix the sign-out wipe does not touch", () => {
    setDeviceProfile("own");
    expect(STORAGE_POLICY_KEY.startsWith("wgw.device.")).toBe(true);
    expect(STORAGE_POLICY_KEY.startsWith("wgw.offline.")).toBe(false);
  });

  it("falls back to defaults on a corrupt value", () => {
    localStorage.setItem(STORAGE_POLICY_KEY, "{nope");
    expect(readStoragePolicyState().profile).toBeNull();
    expect(storagePolicy("drive").mode).toBe("full");
  });

  it("names a governing app for every registered offline domain", () => {
    expect(appForOfflineDomain("meet-chat")).toBe("chat");
    expect(appForOfflineDomain("calendars")).toBe("calendar");
    expect(appForOfflineDomain("versions")).toBe("docs");
    expect(appForOfflineDomain("threads")).toBe("chat");
    expect(appForOfflineDomain("team-labels")).toBe("drive");
    expect(appForOfflineDomain("unknown-domain")).toBeNull();
  });

  it("notifies same-tab subscribers and stops after unsubscribe", () => {
    const listener = vi.fn();
    const stop = subscribeStoragePolicy(listener);
    setStorageMode("drive", "lean");
    expect(listener).toHaveBeenCalledTimes(1);
    stop();
    setStorageMode("drive", "full");
    expect(listener).toHaveBeenCalledTimes(1);
  });
});

describe("migration of the previous release's device setting", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("maps content sync off to a Drive and Docs budget, keeps every mode full, and keeps the old key", () => {
    localStorage.setItem(
      LEGACY_DEVICE_SETTINGS_KEY,
      JSON.stringify({ contentSyncEnabled: false, maxFileSizeBytes: 4 * 1024 * 1024 }),
    );
    for (const app of ["drive", "docs"] as const) {
      const policy = storagePolicy(app);
      expect(policy.mode).toBe("full");
      expect(policy.budget).toEqual({ autoBodySync: false, maxFileSizeBytes: 4 * 1024 * 1024 });
    }
    expect(readStoragePolicyState().profile).toBeNull();
    expect(localStorage.getItem(LEGACY_DEVICE_SETTINGS_KEY)).not.toBeNull();
    expect(localStorage.getItem(STORAGE_POLICY_KEY)).not.toBeNull();
  });

  it("maps the old content sync setting: body sync stays off and the cap still applies", () => {
    localStorage.setItem(LEGACY_DEVICE_SETTINGS_KEY, JSON.stringify({ contentSyncEnabled: false }));
    expect(readOfflineDeviceContentSettings("drive")).toEqual({
      contentSyncEnabled: false,
      maxFileSizeBytes: 8 * 1024 * 1024,
    });
    expect(readOfflineDeviceContentSettings("docs").contentSyncEnabled).toBe(false);
  });

  it("keeps body sync off when the migrated policy cannot be written", () => {
    localStorage.setItem(LEGACY_DEVICE_SETTINGS_KEY, JSON.stringify({ contentSyncEnabled: false }));
    const spy = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("quota");
    });
    try {
      expect(readOfflineDeviceContentSettings("drive").contentSyncEnabled).toBe(false);
      expect(readOfflineDeviceContentSettings("drive").contentSyncEnabled).toBe(false);
    } finally {
      spy.mockRestore();
    }
  });

  it("does not migrate again when the new key is already there", () => {
    setBodySyncBudget("drive", { autoBodySync: true, maxFileSizeBytes: 2 * 1024 * 1024 });
    const before = localStorage.getItem(STORAGE_POLICY_KEY);
    expect(storagePolicy("drive").budget).toEqual({
      autoBodySync: true,
      maxFileSizeBytes: 2 * 1024 * 1024,
    });
    expect(localStorage.getItem(STORAGE_POLICY_KEY)).toBe(before);
  });

  it("does not turn body sync on when it sees neither key", () => {
    expect(readOfflineDeviceContentSettings("drive").contentSyncEnabled).toBe(true);
    expect(localStorage.getItem(STORAGE_POLICY_KEY)).toBeNull();
    expect(localStorage.getItem(LEGACY_DEVICE_SETTINGS_KEY)).toBeNull();
  });

  it("mirrors a settings change to the old key so a previous release still obeys it", () => {
    writeOfflineDeviceContentSettings({ contentSyncEnabled: false, maxFileSizeBytes: 1024 });
    expect(JSON.parse(localStorage.getItem(LEGACY_DEVICE_SETTINGS_KEY) ?? "{}")).toEqual({
      contentSyncEnabled: false,
      maxFileSizeBytes: 1024,
    });
  });

  it("keeps body sync off in mode off whatever the budget says", () => {
    setStorageMode("docs", "off");
    expect(readOfflineDeviceContentSettings("docs").contentSyncEnabled).toBe(false);
    expect(readOfflineDeviceContentSettings("drive").contentSyncEnabled).toBe(true);
  });

  it("adopts a later write by the previous release into both budgets, once", () => {
    setBodySyncBudget("drive", { autoBodySync: true, maxFileSizeBytes: 2 * 1024 * 1024 });
    // An old tab turns body sync off after the new release wrote its mirror.
    localStorage.setItem(
      LEGACY_DEVICE_SETTINGS_KEY,
      JSON.stringify({ contentSyncEnabled: false, maxFileSizeBytes: 2 * 1024 * 1024 }),
    );
    for (const app of ["drive", "docs"] as const) {
      expect(storagePolicy(app).budget).toEqual({
        autoBodySync: false,
        maxFileSizeBytes: 2 * 1024 * 1024,
      });
    }
    // A change in the new release then wins over the adopted value and is mirrored back.
    setBodySyncBudget("drive", { autoBodySync: true });
    expect(storagePolicy("drive").budget?.autoBodySync).toBe(true);
    expect(JSON.parse(localStorage.getItem(LEGACY_DEVICE_SETTINGS_KEY) ?? "{}")).toMatchObject({
      contentSyncEnabled: true,
    });
  });

  it("writes body sync off through to the old key so the previous release stays off", () => {
    setBodySyncBudget("drive", { autoBodySync: false });
    expect(JSON.parse(localStorage.getItem(LEGACY_DEVICE_SETTINGS_KEY) ?? "{}")).toMatchObject({
      contentSyncEnabled: false,
    });
  });

  it("keeps the previous budget when only the old key cannot be written", () => {
    writeOfflineDeviceContentSettings({ contentSyncEnabled: false });
    const real = Storage.prototype.setItem;
    const spy = vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (
      this: Storage,
      key: string,
      value: string,
    ) {
      if (key === LEGACY_DEVICE_SETTINGS_KEY) throw new Error("quota");
      real.call(this, key, value);
    });
    try {
      writeOfflineDeviceContentSettings({ contentSyncEnabled: true });
    } finally {
      spy.mockRestore();
    }
    expect(readOfflineDeviceContentSettings("drive").contentSyncEnabled).toBe(false);
    expect(readOfflineDeviceContentSettings("docs").contentSyncEnabled).toBe(false);
  });
});
