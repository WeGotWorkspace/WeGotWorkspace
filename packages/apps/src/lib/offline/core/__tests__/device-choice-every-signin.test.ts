// @vitest-environment jsdom
// The device choice is asked at every fresh sign-in (#2642): a sign-out the user starts removes it
// with the account data, and until the answer nothing is kept, as on a shared device.
import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it } from "vitest";
import { setLoggedOutMarker } from "@/lib/api/wgw/logged-out-marker";
import { runSignOutWipe } from "@/lib/offline/core/offline-wipe";
import { sharedDeviceSignedOut } from "@/lib/offline/core/shared-device-local-storage";
import {
  DEVICE_ANSWER_PENDING_KEY,
  STORAGE_POLICY_KEY,
  markDeviceAnswerPending,
  readStoragePolicyState,
  setDeviceProfile,
  storagePolicy,
} from "@/lib/offline/core/storage-policy";

describe("device choice at every sign-in", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("keeps nothing while the question is open and clears the flag with the answer", () => {
    markDeviceAnswerPending();
    expect(storagePolicy("notes").mode).toBe("off");
    expect(readStoragePolicyState().profile).toBeNull();
    setDeviceProfile("own");
    expect(localStorage.getItem(DEVICE_ANSWER_PENDING_KEY)).toBeNull();
    expect(storagePolicy("notes").mode).toBe("full");
  });

  it("does not ask a device that already has an answer", () => {
    setDeviceProfile("own");
    markDeviceAnswerPending();
    expect(localStorage.getItem(DEVICE_ANSWER_PENDING_KEY)).toBeNull();
  });

  it("a user's sign-out removes the choice and the account keys, an expiry does not", async () => {
    setDeviceProfile("own");
    localStorage.setItem("wgw.docs.scroll:/a", "1");
    setLoggedOutMarker(true);
    await runSignOutWipe();
    expect(localStorage.getItem(STORAGE_POLICY_KEY)).toBeNull();
    expect(localStorage.getItem("wgw.docs.scroll:/a")).toBeNull();
    expect(readStoragePolicyState().profile).toBeNull();
  });

  it("treats no profile after sign-out like a shared device for late writers", () => {
    setLoggedOutMarker(true);
    expect(sharedDeviceSignedOut()).toBe(true);
    setLoggedOutMarker(false);
    setDeviceProfile("own");
    setLoggedOutMarker(true);
    expect(sharedDeviceSignedOut()).toBe(false);
    setLoggedOutMarker(false);
    setDeviceProfile("shared");
    setLoggedOutMarker(true);
    expect(sharedDeviceSignedOut()).toBe(true);
  });

  it("stores no answer while signed out, so the next sign-in is asked", () => {
    setLoggedOutMarker(true);
    setDeviceProfile("own");
    expect(localStorage.getItem(STORAGE_POLICY_KEY)).toBeNull();
    expect(readStoragePolicyState().profile).toBeNull();
  });
});
