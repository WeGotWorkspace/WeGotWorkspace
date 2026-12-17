import { useSyncExternalStore } from "react";
import {
  DEVICE_ANSWER_PENDING_KEY,
  readStoragePolicyState,
  STORAGE_POLICY_KEY,
  subscribeStoragePolicy,
  type StoragePolicyState,
} from "@/lib/offline/core/storage-policy";

let cached: { raw: string | null; state: StoragePolicyState } | null = null;

/** A stable snapshot: the state object only changes when the stored value does. */
function snapshot(): StoragePolicyState {
  let raw: string | null = null;
  try {
    // The pending flag is a second key: it changes what the state says without touching the first.
    raw = `${window.localStorage.getItem(STORAGE_POLICY_KEY)}|${window.localStorage.getItem(DEVICE_ANSWER_PENDING_KEY)}`;
  } catch {
    raw = null;
  }
  if (cached && cached.raw === raw) return cached.state;
  cached = { raw, state: readStoragePolicyState() };
  return cached.state;
}

/** The whole policy state, live: same-tab writes and other tabs' storage events. */
export function useStoragePolicyState(): StoragePolicyState {
  return useSyncExternalStore(subscribeStoragePolicy, snapshot, snapshot);
}
