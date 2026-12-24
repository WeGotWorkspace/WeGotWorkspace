import { useSyncExternalStore } from "react";
import {
  readStoragePolicyState,
  DEVICE_ANSWER_PENDING_KEY,
  STORAGE_POLICY_KEY,
  subscribeStoragePolicy,
  type StoragePolicyState,
} from "@/lib/offline/core/storage-policy";

let cached: { raw: string | null; pending: string | null; state: StoragePolicyState } | null = null;

/** A stable snapshot: the state object only changes when the stored value does. */
function snapshot(): StoragePolicyState {
  let raw: string | null = null;
  let pending: string | null = null;
  try {
    raw = window.localStorage.getItem(STORAGE_POLICY_KEY);
    pending = window.localStorage.getItem(DEVICE_ANSWER_PENDING_KEY);
  } catch {
    raw = null;
    pending = null;
  }
  if (cached && cached.raw === raw && cached.pending === pending) return cached.state;
  cached = { raw, pending, state: readStoragePolicyState() };
  return cached.state;
}

/** The whole policy state, live: same-tab writes and other tabs' storage events. */
export function useStoragePolicyState(): StoragePolicyState {
  return useSyncExternalStore(subscribeStoragePolicy, snapshot, snapshot);
}
