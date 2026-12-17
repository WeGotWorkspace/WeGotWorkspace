// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";

const changeStorageMode = vi.fn();
vi.mock("@/lib/offline/core/storage-mode-change", () => ({
  changeStorageMode: (...args: unknown[]) => changeStorageMode(...args),
}));

import { makeDeviceOwn } from "@/lib/offline/core/device-own";
import {
  DEVICE_ANSWER_PENDING_KEY,
  markDeviceAnswerPending,
  readStoragePolicyState,
  storagePolicy,
} from "@/lib/offline/core/storage-policy";

describe("makeDeviceOwn from the sign-in question", () => {
  beforeEach(() => {
    localStorage.clear();
    changeStorageMode.mockReset();
    markDeviceAnswerPending();
  });

  it("copies every app through the mode change with the apps still off, then turns saving on", async () => {
    const seen: string[] = [];
    changeStorageMode.mockImplementation(async (app: string) => {
      seen.push(`${app}:${storagePolicy(app as never).mode}:${readStoragePolicyState().profile}`);
      return { ok: true };
    });
    await makeDeviceOwn();
    expect(seen).toHaveLength(7);
    expect(seen.every((row) => row.endsWith(":off:own"))).toBe(true);
    expect(localStorage.getItem(DEVICE_ANSWER_PENDING_KEY)).toBeNull();
  });

  it("puts the open question back when the first copy fails", async () => {
    changeStorageMode.mockResolvedValue({ ok: false, reason: "copy-failed" });
    await expect(makeDeviceOwn()).rejects.toThrow(/could not be moved/);
    expect(readStoragePolicyState().profile).toBeNull();
    expect(localStorage.getItem(DEVICE_ANSWER_PENDING_KEY)).toBe("1");
    expect(storagePolicy("notes").mode).toBe("off");
  });
});
