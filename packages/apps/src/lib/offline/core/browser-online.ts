import { isServerOutageResponse, ServerUnavailableError } from "@/lib/api/api-error";
import { registeredReachabilityProbeUrl } from "@/lib/offline/core/reachability-probe-url";
import { shortenWithJitter } from "@/lib/traffic/jitter";
import { claimRecoveryDelayMs } from "@/lib/traffic/recovery-turn";

/** Read the browser's current online flag (SSR-safe). */
export function readBrowserOnline(): boolean {
  return typeof navigator !== "undefined" ? navigator.onLine : true;
}

/** TypeError texts for a fetch that never reached a server (Chrome, Firefox, React Native, Safari). */
const NETWORK_FAILURE_TEXTS = [
  "failed to fetch",
  "networkerror",
  "network request failed",
  "load failed",
];

/** True when a fetch failed because the device/network is unreachable (not HTTP 4xx/5xx). */
export function isFetchNetworkError(error: unknown): boolean {
  if (error instanceof DOMException) {
    if (error.name === "AbortError") return false;
    if (error.name === "NetworkError") return true;
  }
  if (error instanceof TypeError) {
    const message = error.message.toLowerCase();
    // eslint-disable-next-line no-restricted-syntax -- reviewed exception (#1642): no server, no status
    return NETWORK_FAILURE_TEXTS.some((text) => message.includes(text));
  }
  return false;
}

/**
 * True when the server could not be reached: the request never got there, or the
 * host answered that the server behind it is down (502/503/504 without the app's
 * JSON). Offline fallbacks (cache reads, outbox writes) use this one rule (#3194).
 * A 500 or a 4xx is the app answering, so it stays an error.
 */
export function isServerUnreachableError(error: unknown): boolean {
  return isFetchNetworkError(error) || error instanceof ServerUnavailableError;
}

/** Why the workspace has no server: the device is offline, or the server is down. */
export type OfflineReason = "device" | "server";

/** `null` while online; otherwise whether the device or the server is the problem. */
export function readOfflineReason(online: boolean): OfflineReason | null {
  if (online) return null;
  return readBrowserOnline() ? "server" : "device";
}

/**
 * Probe reachability while offline with a stale `navigator.onLine` (DevTools service-worker
 * offline, a firewall block). Each failed probe doubles the wait (2 s … 60 s); jitter only
 * shortens it. Tabs share every probe result, so one try serves the whole browser (#2288).
 */
const OFFLINE_PROBE_FIRST_WAIT_MS = 2000;
const OFFLINE_PROBE_MAX_WAIT_MS = 60_000;
const PROBE_CHANNEL_NAME = "wgw-reachability";
/** A probe the server does not answer within this time counts as unreachable. */
export const REACHABILITY_PROBE_TIMEOUT_MS = 10_000;

type ProbeMessage = {
  type: typeof PROBE_CHANNEL_NAME;
  reachable: boolean;
  /** The sender went offline after `failures` failed rounds: receivers follow (#2296). */
  offline?: boolean;
  failures?: number;
};

function isProbeMessage(value: unknown): value is ProbeMessage {
  return (
    typeof value === "object" &&
    value !== null &&
    (value as ProbeMessage).type === PROBE_CHANNEL_NAME &&
    typeof (value as ProbeMessage).reachable === "boolean"
  );
}

/** The wait after `failures` failed probes in a row (before jitter). */
export function offlineProbeWaitMs(failures: number): number {
  const exponent = Math.max(0, failures - 1);
  return Math.min(OFFLINE_PROBE_FIRST_WAIT_MS * 2 ** exponent, OFFLINE_PROBE_MAX_WAIT_MS);
}

type ConnectivityHub = {
  online: boolean;
  subscribers: Set<() => void>;
  started: boolean;
  probeController?: AbortController;
  offlinePollId?: number;
  deferredId?: number;
  /** Failed probes in a row, from this tab or another tab of this browser. */
  failures: number;
  /** The push stream is healthy: it is the online check, the probe stays quiet (#2296). */
  pushHealthy?: boolean;
  channel?: BroadcastChannel | null;
  /** A hidden tab waits for its turn before it reports the connection as back (#2284). */
  recoveryTimerId?: number;
  recoveryPending?: boolean;
};

function getConnectivityHub(): ConnectivityHub | null {
  if (typeof window === "undefined") return null;
  const w = window as Window & { __wgwConnectivityHub?: ConnectivityHub };
  if (!w.__wgwConnectivityHub) {
    w.__wgwConnectivityHub = {
      online: readBrowserOnline(),
      subscribers: new Set(),
      started: false,
      failures: 0,
    };
  }
  return w.__wgwConnectivityHub;
}

function notifyConnectivitySubscribers(hub: ConnectivityHub): void {
  for (const subscriber of hub.subscribers) {
    subscriber();
  }
}

function reachabilityProbeUrl(): URL {
  const target = registeredReachabilityProbeUrl() ?? import.meta.env.BASE_URL;
  return new URL(target, window.location.origin);
}

/**
 * Probe reachability. Catches DevTools "offline before navigation" where
 * `navigator.onLine` stays true until the offline event fires, a host that answers
 * that the server is down, and a server that does not answer at all.
 */
export async function probeBrowserReachable(signal?: AbortSignal): Promise<boolean> {
  if (!readBrowserOnline()) {
    return false;
  }
  const controller = new AbortController();
  const forwardAbort = () => controller.abort();
  signal?.addEventListener("abort", forwardAbort, { once: true });
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, REACHABILITY_PROBE_TIMEOUT_MS);
  try {
    const res = await fetch(reachabilityProbeUrl(), {
      method: "HEAD",
      cache: "no-store",
      signal: controller.signal,
    });
    return !isServerOutageResponse(res);
  } catch (error) {
    if (timedOut) return false;
    return isFetchNetworkError(error) ? false : true;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", forwardAbort);
  }
}

/** Snapshot for useSyncExternalStore; may reflect probe results when navigator.onLine is stale. */
export function getConnectivitySnapshot(): boolean {
  return getConnectivityHub()?.online ?? readBrowserOnline();
}

function clearOfflinePoll(hub: ConnectivityHub): void {
  if (hub.offlinePollId === undefined) return;
  window.clearTimeout(hub.offlinePollId);
  hub.offlinePollId = undefined;
}

function shareProbeResult(
  hub: ConnectivityHub,
  reachable: boolean,
  offlineFailures?: number,
): void {
  const message: ProbeMessage =
    offlineFailures === undefined
      ? { type: PROBE_CHANNEL_NAME, reachable }
      : { type: PROBE_CHANNEL_NAME, reachable, offline: true, failures: offlineFailures };
  try {
    hub.channel?.postMessage(message);
  } catch {
    // Channel closed (hub reset): nobody to tell.
  }
}

/** Wait (shortened by jitter) after the latest failure, then probe again. */
function armNextProbe(hub: ConnectivityHub): void {
  clearOfflinePoll(hub);
  if (hub.online || hub.pushHealthy || !readBrowserOnline()) return;
  hub.offlinePollId = window.setTimeout(
    () => {
      hub.offlinePollId = undefined;
      if (hub.online || hub.pushHealthy || !readBrowserOnline()) return;
      scheduleReachabilityProbe(hub);
    },
    shortenWithJitter(offlineProbeWaitMs(hub.failures)),
  );
}

function scheduleReachabilityProbe(hub: ConnectivityHub): void {
  hub.probeController?.abort();
  clearOfflinePoll(hub);
  if (!readBrowserOnline() || hub.pushHealthy) {
    return;
  }
  hub.probeController = new AbortController();
  const { signal } = hub.probeController;
  void probeBrowserReachable(signal).then((reachable) => {
    if (signal.aborted) return;
    shareProbeResult(hub, reachable);
    if (!reachable) {
      hub.failures += 1;
      setConnectivityOnline(hub, false);
      armNextProbe(hub);
      return;
    }
    hub.failures = 0;
    if (readBrowserOnline()) {
      setConnectivityOnline(hub, true);
    }
  });
}

/**
 * The push stream got a response from the server (`true`) or failed to reach
 * it (`false`). A response counts as a probe success, a failure feeds the
 * probe backoff; other tabs hear it too (#2296).
 */
export function reportReachability(reachable: boolean): void {
  const hub = getConnectivityHub();
  if (!hub) return;
  shareProbeResult(hub, reachable);
  if (reachable) {
    // A late probe failure must not undo a response the stream just got.
    hub.probeController?.abort();
    hub.failures = 0;
    if (readBrowserOnline()) setConnectivityOnline(hub, true);
    return;
  }
  hub.probeController?.abort();
  hub.failures += 1;
  // While push is healthy one failed round only counts; going offline here would
  // abort the request in the transport and end push health at once.
  if (hub.pushHealthy) return;
  setConnectivityOnline(hub, false);
  armNextProbe(hub);
}

/**
 * A request got the host's answer that the server is down (#3194). Unlike one failed
 * push round, that is proof, so the tab goes offline at once, even while push is
 * healthy: the push stream then stops and the probe takes over, and other tabs follow.
 */
export function reportServerOutage(): void {
  const hub = getConnectivityHub();
  if (!hub || !hub.online || !readBrowserOnline()) return;
  hub.probeController?.abort();
  hub.failures += 1;
  setConnectivityOnline(hub, false);
  shareProbeResult(hub, false, hub.failures);
  armNextProbe(hub);
}

/** The push stream's health: while it is healthy no separate probe runs (#2296). */
export function setPushHealthy(healthy: boolean): void {
  const hub = getConnectivityHub();
  if (!hub || hub.pushHealthy === healthy) return;
  hub.pushHealthy = healthy;
  if (healthy) {
    hub.probeController?.abort();
    clearOfflinePoll(hub);
    if (readBrowserOnline()) setConnectivityOnline(hub, true);
    return;
  }
  // Push turned unhealthy after network failures: now the tab is offline and the probe runs.
  if (hub.failures > 0) {
    // Only the tab that was still online (the leader) announces; a follower already
    // applied the notice, and a repeat would restart every tab's backoff.
    const wasOnline = hub.online;
    setConnectivityOnline(hub, false);
    if (wasOnline) shareProbeResult(hub, false, hub.failures);
  }
  armNextProbe(hub);
}

/** Another tab went offline after failed push rounds: follow it and start our own backoff. */
function onSharedOffline(hub: ConnectivityHub, failures: number): void {
  if (!readBrowserOnline()) return;
  hub.probeController?.abort();
  hub.failures = Math.max(hub.failures, failures);
  setConnectivityOnline(hub, false);
  armNextProbe(hub);
}

/** Another tab probed: a failure counts as our attempt, a success brings us online. */
function onSharedProbeResult(hub: ConnectivityHub, reachable: boolean): void {
  if (!readBrowserOnline()) return;
  if (reachable) {
    if (hub.online) return;
    hub.probeController?.abort();
    hub.failures = 0;
    setConnectivityOnline(hub, true);
    return;
  }
  if (hub.online) return;
  hub.probeController?.abort();
  hub.failures += 1;
  armNextProbe(hub);
}

function cancelRecoveryTurn(hub: ConnectivityHub): void {
  hub.recoveryPending = false;
  if (hub.recoveryTimerId === undefined) return;
  window.clearTimeout(hub.recoveryTimerId);
  hub.recoveryTimerId = undefined;
}

function applyConnectivityOnline(hub: ConnectivityHub, online: boolean): void {
  if (hub.online === online) return;
  hub.online = online;
  if (online) {
    clearOfflinePoll(hub);
  }
  notifyConnectivitySubscribers(hub);
}

/** The connection is back for a hidden tab: wait for the browser-wide turn, then tell the tab. */
function deferRecovery(hub: ConnectivityHub): void {
  if (hub.recoveryPending) return;
  hub.recoveryPending = true;
  void claimRecoveryDelayMs().then(
    (delay) => {
      if (!hub.recoveryPending) return;
      hub.recoveryTimerId = window.setTimeout(() => finishRecovery(hub), delay);
    },
    () => finishRecovery(hub),
  );
}

function finishRecovery(hub: ConnectivityHub): void {
  if (!hub.recoveryPending) return;
  cancelRecoveryTurn(hub);
  applyConnectivityOnline(hub, true);
}

function setConnectivityOnline(hub: ConnectivityHub, online: boolean): void {
  if (!online) {
    cancelRecoveryTurn(hub);
    applyConnectivityOnline(hub, false);
    return;
  }
  if (hub.online) return;
  // The tab the user looks at re-reads at once; hidden tabs come back one after
  // another, so five apps do not catch up in the same seconds (#2284).
  if (typeof document !== "undefined" && document.visibilityState === "hidden") {
    deferRecovery(hub);
    return;
  }
  cancelRecoveryTurn(hub);
  applyConnectivityOnline(hub, true);
}

function ensureConnectivityHubStarted(hub: ConnectivityHub): void {
  if (hub.started) return;
  hub.started = true;

  const onOnline = () => {
    hub.probeController?.abort();
    clearOfflinePoll(hub);
    hub.failures = 0;
    scheduleReachabilityProbe(hub);
  };
  const onOffline = () => {
    hub.probeController?.abort();
    setConnectivityOnline(hub, false);
  };
  const onVisible = () => {
    if (document.visibilityState === "visible" && hub.recoveryPending) finishRecovery(hub);
  };
  document.addEventListener("visibilitychange", onVisible);
  const onFocus = () => {
    if (hub.online) return;
    scheduleReachabilityProbe(hub);
  };

  hub.channel =
    typeof BroadcastChannel === "function" ? new BroadcastChannel(PROBE_CHANNEL_NAME) : null;
  if (hub.channel) {
    hub.channel.onmessage = (event: MessageEvent) => {
      if (!isProbeMessage(event.data)) return;
      if (event.data.offline) onSharedOffline(hub, event.data.failures ?? 1);
      else onSharedProbeResult(hub, event.data.reachable);
    };
  }

  window.addEventListener("online", onOnline);
  window.addEventListener("offline", onOffline);
  window.addEventListener("focus", onFocus);

  hub.online = readBrowserOnline();
  notifyConnectivitySubscribers(hub);
  hub.deferredId = window.setTimeout(() => {
    if (!readBrowserOnline()) {
      setConnectivityOnline(hub, false);
    }
  }, 0);
  scheduleReachabilityProbe(hub);
}

/** Subscribe to browser online/offline events. No-op outside the browser. */
export function subscribeBrowserOnline(onStoreChange: () => void): () => void {
  const hub = getConnectivityHub();
  if (!hub) {
    return () => undefined;
  }

  ensureConnectivityHubStarted(hub);
  hub.subscribers.add(onStoreChange);
  onStoreChange();

  return () => {
    hub.subscribers.delete(onStoreChange);
  };
}

/** Clears the shared browser connectivity hub. For unit tests only. */
export function resetConnectivityHubForTests(): void {
  if (typeof window === "undefined") return;
  const w = window as Window & { __wgwConnectivityHub?: ConnectivityHub };
  w.__wgwConnectivityHub?.probeController?.abort();
  w.__wgwConnectivityHub?.channel?.close();
  if (w.__wgwConnectivityHub) {
    clearOfflinePoll(w.__wgwConnectivityHub);
    cancelRecoveryTurn(w.__wgwConnectivityHub);
  }
  delete w.__wgwConnectivityHub;
}
