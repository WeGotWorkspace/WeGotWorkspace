import { useEffect, useRef, useSyncExternalStore } from "react";
import {
  getConnectivitySnapshot,
  type OfflineReason,
  readOfflineReason,
  subscribeBrowserOnline,
} from "@/lib/offline/core/browser-online";

export type ConnectivityState = {
  online: boolean;
  /** `null` while online; `"server"` when the device is online but the server is not (#3194). */
  offlineReason: OfflineReason | null;
};

type ConnectivitySnapshot = "online" | OfflineReason;

function readConnectivity(): ConnectivitySnapshot {
  return readOfflineReason(getConnectivitySnapshot()) ?? "online";
}

/** The hub, plus the browser's own flag: it decides between device and server. */
function subscribeConnectivity(onChange: () => void): () => void {
  const unsubscribe = subscribeBrowserOnline(onChange);
  window.addEventListener("online", onChange);
  window.addEventListener("offline", onChange);
  return () => {
    unsubscribe();
    window.removeEventListener("online", onChange);
    window.removeEventListener("offline", onChange);
  };
}

export function useConnectivity(): ConnectivityState {
  const state = useSyncExternalStore<ConnectivitySnapshot>(
    subscribeConnectivity,
    readConnectivity,
    () => "online",
  );
  return state === "online"
    ? { online: true, offlineReason: null }
    : { online: false, offlineReason: state };
}

/** What the account marker says while offline: the device, or the server (#3194). */
export function offlineStatusText(reason: OfflineReason | null): string {
  return reason === "server" ? "Server unreachable" : "Offline";
}

/** Runs `callback` after connectivity returns from offline (including stale `navigator.onLine`). */
export function useOnReconnect(callback: () => void): void {
  const callbackRef = useRef(callback);
  callbackRef.current = callback;

  useEffect(() => {
    let wasOffline = !getConnectivitySnapshot();

    const onConnectivityChange = () => {
      const online = getConnectivitySnapshot();
      if (!online) {
        wasOffline = true;
        return;
      }
      if (!wasOffline) return;
      wasOffline = false;
      callbackRef.current();
    };

    return subscribeBrowserOnline(onConnectivityChange);
  }, []);
}
