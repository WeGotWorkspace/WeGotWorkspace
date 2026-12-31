import { invalidateTabReadsOnPush } from "@/lib/api/wgw/tab-shared-read";
import { applyPushToWgwJmapReads, wgwJmapSession } from "@/lib/api/wgw/wgw-jmap-client";
import {
  wgwApiBaseUrl,
  wgwAwaitSessionRefreshForReconnect,
  wgwFetch,
  wgwIsGuestSession,
  wgwLiveApiEnabled,
} from "@/lib/api/wgw/http";
import { installUserActivity, onUserResumed, userIsIdle } from "@/lib/activity/user-activity";
import { EventSourceTransport } from "@/lib/jmap-client/push/event-source-transport";
import { isPushMessage, JmapPushHub, type PushMessage } from "@/lib/jmap-client/push/jmap-push-hub";
import {
  subscribeMeshCheckNow,
  meshLinked,
  meshSlowClassReady,
  subscribeMeshLinked,
} from "@/lib/jmap-client/push/mesh-check-now";
import { meetCallAwake } from "@/lib/jmap-client/push/meet-call-awake";
import { browserWebLocks } from "@/lib/jmap-client/push/web-locks-leader";
import {
  getConnectivitySnapshot,
  isServerUnreachableError,
  reportReachability,
  setPushHealthy,
  subscribeBrowserOnline,
} from "@/lib/offline/core/browser-online";
import { crossTabTopic } from "@/lib/offline/core/cross-tab-topic";
import {
  pushHeartbeatHeaderValue,
  RTC_PUSH_PEERS_HEADER,
} from "@/lib/rtc/session/push-heartbeat-peers";
import { LIVE_WAKE_COVERAGE } from "@/lib/live/sources";
import { readTierHealth, type TierHealth } from "@/lib/live/tier-health";
import { readRtcBrowserId } from "@/lib/rtc/signaling/browser-id";

const CHANNEL = "wgw-jmap-push";
/** Header the push rate limiter keys its per-browser bucket on (`JmapPushRateLimiters`). */
const BROWSER_ID_HEADER = "X-WGW-Browser-Id";

/**
 * The advertised `eventSourceUrl` expanded for this client (`types=*`,
 * `closeafter=state`, `ping=0`) and made relative to the API base, because
 * `wgwFetch` adds the base itself.
 */
export function eventSourcePath(template: string, origin: string): string {
  const expanded = template
    .replace("{types}", "*")
    .replace("{closeafter}", "state")
    .replace("{ping}", "0");
  const url = new URL(expanded, origin);
  const path = url.pathname + url.search;
  // The base is a path (`/api/v1`) or an absolute URL; compare its path part.
  const base = new URL(wgwApiBaseUrl(), origin).pathname.replace(/\/$/, "");
  return path.startsWith(`${base}/`) ? path.slice(base.length) : path;
}

/**
 * Reads `eventSourceUrl` from the JMAP session. Null means no push for this
 * session (a guest share, or a server that advertises none); a failed request
 * throws, so the transport backs off and asks again.
 */
export async function resolveEventSourcePath(origin: string): Promise<string | null> {
  if (wgwIsGuestSession()) return null;
  // The tab's shared session: a failed read throws, so the transport backs off and asks again.
  const session: { eventSourceUrl?: unknown } = await wgwJmapSession();
  return typeof session.eventSourceUrl === "string"
    ? eventSourcePath(session.eventSourceUrl, origin)
    : null;
}

export function documentVisibility() {
  return {
    visible: () => document.visibilityState === "visible",
    subscribe: (listener: () => void) => {
      document.addEventListener("visibilitychange", listener);
      return () => document.removeEventListener("visibilitychange", listener);
    },
  };
}

/** When this window last got focus; a window focused at load counts from then. */
function windowFocus() {
  let focusedAt = document.hasFocus() ? Date.now() : 0;
  const listeners = new Set<() => void>();
  window.addEventListener("focus", () => {
    focusedAt = Date.now();
    for (const listener of listeners) listener();
  });
  return {
    focusedAt: () => focusedAt,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

export function randomTabId(): string {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  return [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function createHub(): JmapPushHub {
  let path: Promise<string | null> | null = null;
  const resolvePath = () => {
    path ??= resolveEventSourcePath(window.location.origin).catch((error: unknown) => {
      path = null;
      throw error;
    });
    return path;
  };
  return new JmapPushHub({
    tabId: randomTabId(),
    topic: crossTabTopic<PushMessage>(CHANNEL, isPushMessage),
    locks: browserWebLocks(),
    visibility: documentVisibility(),
    awake: meetCallAwake,
    focus: windowFocus(),
    onPageHide: (listener) => {
      window.addEventListener("pagehide", listener);
      return () => window.removeEventListener("pagehide", listener);
    },
    createEventSource: (ctx) =>
      new EventSourceTransport({
        url: resolvePath,
        fetch: (url, init) => wgwFetch(url, init),
        lastEventId: ctx.lastEventId,
        everyTabHidden: ctx.everyTabHidden,
        // 6 s instead of 3 s while nobody used any tab for 2 min (#2294).
        userIdle: () => userIsIdle(),
        onStatus: ctx.onStatus,
        // A push response is the online check; a push that never reached the server feeds the probe backoff (#2296).
        onResponse: () => reportReachability(true),
        onRequestError: (error) => {
          if (isServerUnreachableError(error)) reportReachability(false);
        },
        connectivity: {
          online: getConnectivitySnapshot,
          subscribe: (listener) =>
            subscribeBrowserOnline(() => listener(getConnectivitySnapshot())),
        },
        refreshAuth: wgwAwaitSessionRefreshForReconnect,
        // A presence mesh linked to every colleague in its rooms carries their wakes; the bell
        // then waits 5 s (#1943), or the server's slow class, 15 s on `shared` (#2984).
        mesh: { linked: meshSlowClassReady, subscribe: subscribeMeshLinked },
        timing: { slowClass: LIVE_WAKE_COVERAGE === "all-ui-writes" },
        headers: (): Record<string, string> => {
          const headers: Record<string, string> = {};
          const browserId = readRtcBrowserId();
          if (browserId) headers[BROWSER_ID_HEADER] = browserId;
          // Each read keeps this browser's signaling peers alive, so quiet rooms need no poll (#2287).
          const peers = pushHeartbeatHeaderValue();
          if (peers) headers[RTC_PUSH_PEERS_HEADER] = peers;
          return headers;
        },
      }),
    // A peer's room wake reconnects the stream early: one read per wake gap, 20 a minute (#2982).
    roomWakes: (listener) => subscribeMeshCheckNow((wake) => listener(wake)),
  });
}

/** The tier health of this tab for Copy diagnostics (#2590). Opens no stream and creates no hub. */
export function readCurrentTierHealth(now: number = Date.now()): TierHealth | null {
  if (typeof window === "undefined" || !wgwLiveApiEnabled()) return null;
  return readTierHealth({
    now,
    meshLinked: meshLinked(),
    pushConnected: hub?.connected ?? false,
    leading: hub?.leading ?? false,
    tabVisible: typeof document === "undefined" || document.visibilityState === "visible",
  });
}

let hub: JmapPushHub | null | undefined;

/**
 * This tab's JMAP push hub, or null with mock data (Storybook, tests) or
 * outside a browser. It opens no stream until an app subscribes.
 */
export function defaultJmapPushHub(): JmapPushHub | null {
  if (hub !== undefined) return hub;
  hub = typeof window !== "undefined" && wgwLiveApiEnabled() ? createHub() : null;
  if (hub) {
    installUserActivity();
    const created = hub;
    // A pushed state may make a shared read stale: the next one asks the server.
    created.observe((changed) => {
      applyPushToWgwJmapReads(changed);
      invalidateTabReadsOnPush();
    });
    // While the stream is healthy it is the online check: the probe stays quiet (#2296).
    created.subscribeStatus(setPushHealthy);
    // Back from idle: the longer idle interval must not hold up the first news.
    onUserResumed(() => created.wake("active"));
  }
  return hub;
}
