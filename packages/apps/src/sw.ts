/// <reference lib="webworker" />
import { clientsClaim } from "workbox-core";
import { PrecacheController, PrecacheRoute } from "workbox-precaching";
import { NavigationRoute, registerRoute, Route } from "workbox-routing";
import { PWA_NAVIGATE_FALLBACK_DENYLIST } from "./lib/offline/core/pwa-navigate-fallback-denylist";
import { installSkipWaitingHandler } from "./lib/offline/core/sw-skip-waiting-message";
import {
  answerFromCacheOrNetwork,
  fetchAndStoreEntry,
  fillPaceOverride,
  ShellFill,
} from "./lib/offline/core/sw-shell-fill";
import { parseShellFillMessage } from "./lib/offline/core/sw-shell-fill-message";
import {
  notificationClickTarget,
  pickNotificationClient,
  WGW_NOTIFICATION_NAVIGATE_MESSAGE,
} from "./lib/notifications/notification-click-navigate";
import { formatNotificationCopy } from "./notifications-core/src/format-notification-copy";
import { parseNotificationPushPayload } from "./notifications-core/src/parse-notification-push-payload";
import {
  pushDeliveryPlan,
  WGW_NOTIFICATION_PUSHED_MESSAGE,
} from "./notifications-core/src/push-delivery";
import {
  handlePushSubscriptionChange,
  serviceWorkerApiBaseUrl,
} from "./notifications-core/src/push-subscription-change";
import { readPushScopes, readSharedDeviceFlag } from "./lib/notifications/push-scope";
import {
  classifyRequest,
  DEFAULT_GOVERNOR_OPTIONS,
  isGovernedClass,
  isLaneSignal,
  RequestGovernor,
  TRAFFIC_CLASS_HEADER,
  WGW_SIGNALING_LANE_MESSAGE,
} from "./lib/traffic/request-governor";

declare let self: ServiceWorkerGlobalScope & {
  __WB_MANIFEST: Array<{ url: string; revision: string | null; shell?: boolean }>;
};

/** Not in the TypeScript webworker lib yet. */
type PushSubscriptionChangeEvent = ExtendableEvent & {
  readonly oldSubscription?: PushSubscription | null;
  readonly newSubscription?: PushSubscription | null;
};

// No automatic skipWaiting in production: a new worker waits until the page asks for it
// (the SKIP_WAITING message handled below), which sw-update.ts sends per update
// (not on localhost / 127.0.0.1, where it returns early).
// Shell only (#2642): this worker precaches the build and answers navigations from it. It
// registers no runtime cache for API responses, so a shared device profile has no synced data
// in Cache Storage either, and the policy needs no second strategy for it.
//
// Shell first (#3275): install fetches only the entries the build flags `shell`
// (see `scripts/sw-shell-entries.ts`). Every other entry is answered from the
// network and cached on first use, and the background fill below fetches the
// rest at a calm pace. `precache` knows the whole manifest: it maps URLs to
// keys, serves navigations, and on activate deletes every key this version does
// not list, as before. `shellInstall` lists only the shell and only installs;
// a build that flags nothing (Storybook) installs everything, as before #3275.
// Workbox injects the manifest at the one place that names it.
const manifest = self.__WB_MANIFEST;
const precache = new PrecacheController();
precache.addToCacheList(manifest);
const shellEntries = manifest.filter((entry) => entry.shell);
const shellInstall = new PrecacheController();
shellInstall.addToCacheList(shellEntries.length > 0 ? shellEntries : manifest);
self.addEventListener("install", (event) => {
  void shellInstall.install(event);
});
self.addEventListener("activate", (event) => {
  void precache.activate(event);
});
const precacheCache = () => self.caches.open(precache.strategy.cacheName);
// Icons and manifests carry `?v=` (cache bust); without ignoring it every app
// switch fetched them from the host instead of the precache (shared hosting budget).
const precacheMatch = new PrecacheRoute(precache, {
  ignoreURLParametersMatching: [/^utm_/, /^fbclid$/, /^v$/],
});
registerRoute(
  new Route(precacheMatch.match, async ({ request, event, params }) =>
    answerFromCacheOrNetwork(
      request,
      (params as { cacheKey: string }).cacheKey,
      await precacheCache(),
      (r) => self.fetch(r),
      (work) => (event as ExtendableEvent | undefined)?.waitUntil(work),
    ),
  ),
);
if (import.meta.env.PROD) {
  registerRoute(
    new NavigationRoute(precache.createHandlerBoundToURL("index.html"), {
      denylist: [...PWA_NAVIGATE_FALLBACK_DENYLIST],
    }),
  );
} else {
  // Dev SW exists for Web Push; skip SPA fallback so Vite HMR is not intercepted.
  void self.skipWaiting();
}
clientsClaim();

// `updateSW(true)` posts SKIP_WAITING to the waiting worker. With injectManifest the
// worker must answer it, or the update never activates while a tab is open (#2756).
installSkipWaitingHandler(self);

// Shared hosting traffic budget (#2291): every tab's API requests pass one
// governor. Polls wait their turn, session reads are shared, everything else
// goes on natively (no respondWith); a write drops the shared answers.
const governorApiPrefix = new URL(
  serviceWorkerApiBaseUrl(import.meta.env.VITE_WGW_API_BASE_URL as string | undefined),
  self.location.origin,
).pathname.replace(/\/$/, "");
const governor = new RequestGovernor({
  ...DEFAULT_GOVERNOR_OPTIONS,
  now: () => Date.now(),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  fetch: (request) => self.fetch(request),
});

// Background fill (#3275): the rest of the manifest, at the pace documented in
// `SHELL_FILL_PACE`. Started and kept going by the page's nudges; it answers a
// status question on a message port. The pwa e2e build shortens the pause
// (`VITE_WGW_SW_FILL_PAUSE_MS`) so its offline check does not wait half an hour.
const shellFill = new ShellFill({
  entries: [...precache.getURLsToCacheKeys()].map(([url, cacheKey]) => ({
    url,
    cacheKey,
    revision: cacheKey === url ? null : new URL(cacheKey).searchParams.get("__WB_REVISION__"),
  })),
  cachedKeys: async () =>
    new Set((await (await precacheCache()).keys()).map((request) => request.url)),
  fetchAndStore: async (entry) =>
    fetchAndStoreEntry(entry, await precacheCache(), (request) => self.fetch(request)),
  isOnline: () => self.navigator.onLine,
  isBraked: () => governor.isBraked(),
  // A new version is on its way: stop, so it can activate (see ShellFillDeps).
  superseded: () => Boolean(self.registration.installing || self.registration.waiting),
  now: () => Date.now(),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  pace: fillPaceOverride(import.meta.env.VITE_WGW_SW_FILL_PAUSE_MS as string | undefined),
});
self.addEventListener("message", (event) => {
  const message = parseShellFillMessage(event.data);
  if (!message) return;
  if (message.action === "start") {
    event.waitUntil(shellFill.start(message.loaded));
    return;
  }
  const port = event.ports[0];
  if (port) event.waitUntil(shellFill.status().then((status) => port.postMessage(status)));
});

// Meet call setup (#2419): the page tells the worker when a call joins,
// negotiates or ends; the governor opens and closes the signaling lane.
self.addEventListener("message", (event) => {
  const data = event.data as { type?: unknown; signal?: unknown } | null;
  if (data?.type !== WGW_SIGNALING_LANE_MESSAGE || !isLaneSignal(data.signal)) return;
  governor.signalLane(data.signal);
});
self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin) return;
  const kind = classifyRequest(
    event.request.method,
    url,
    governorApiPrefix,
    event.request.headers.get(TRAFFIC_CLASS_HEADER),
  );
  // Background fill (#3275): anything but a poll is the app's own request, and
  // the fill waits until those have been quiet for a while.
  if (kind !== "background" && kind !== "priority") shellFill.noteAppRequest();
  if (!kind) return;
  if (!isGovernedClass(kind)) {
    governor.observe(kind as "foreground" | "write");
    return;
  }
  event.respondWith(governor.handle(event.request, kind));
});

self.addEventListener("push", (event) => {
  event.waitUntil(
    (async () => {
      let raw: unknown = null;
      try {
        raw = event.data ? event.data.json() : null;
      } catch {
        raw = null;
      }
      const parsed = parseNotificationPushPayload(raw);
      if (!parsed) return;
      // A visible window gets the row at once; where the browser allows it, it
      // then shows no OS notification (#1670, docs/architecture/notifications.md).
      const clientList = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      const windows = clientList.filter(
        (client): client is WindowClient => "visibilityState" in client,
      );
      const plan = pushDeliveryPlan(windows, self.navigator.userAgent, parsed.item);
      for (const client of plan.postTo) {
        client.postMessage({ type: WGW_NOTIFICATION_PUSHED_MESSAGE, item: parsed.item });
      }
      if (!plan.showNotification) return;
      // Worded on the device from the facts, so times read in its time zone like the bell row;
      // a payload without facts keeps the server's title and body.
      const copy = parsed.item
        ? formatNotificationCopy(parsed.item)
        : { title: parsed.title, body: parsed.body };
      await self.registration.showNotification(copy.title, {
        body: copy.body ?? "",
        tag: parsed.tag,
        data: { navigate: parsed.navigate, scope: parsed.scope },
        // Worker NotificationOptions include `renotify`; DOM lib in the app tsconfig does not.
        ...({ renotify: parsed.renotify } as NotificationOptions),
      });
    })(),
  );
});

// The browser rotated or expired the subscription: register the new endpoint now,
// not on the next app open. See docs/architecture/suite-notify.md.
self.addEventListener("pushsubscriptionchange", (event) => {
  const change = event as PushSubscriptionChangeEvent;
  change.waitUntil(
    handlePushSubscriptionChange(
      {
        oldSubscription: change.oldSubscription ?? null,
        newSubscription: change.newSubscription ?? null,
      },
      {
        apiBaseUrl: serviceWorkerApiBaseUrl(
          import.meta.env.VITE_WGW_API_BASE_URL as string | undefined,
        ),
        fetch: (input, init) => self.fetch(input, init),
        pushManager: self.registration.pushManager,
        locks: self.navigator.locks ?? null,
        readScopes: () => readPushScopes(self.indexedDB),
        isSharedDevice: () => readSharedDeviceFlag(self.indexedDB),
      },
    ),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const data = event.notification.data as { navigate?: unknown; scope?: unknown } | null;
  // Open inside the app that received the push (#1606); `/` for older notifications.
  const target = notificationClickTarget(data?.navigate, data?.scope, self.location.origin);
  event.waitUntil(openOrFocusNotificationTarget(target));
});

async function openOrFocusNotificationTarget(
  target: ReturnType<typeof notificationClickTarget>,
): Promise<WindowClient | null> {
  const clientList = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
  const windows = clientList.filter((client): client is WindowClient => "focus" in client);
  const client = pickNotificationClient(windows, target.scope);
  if (client) {
    client.postMessage({ type: WGW_NOTIFICATION_NAVIGATE_MESSAGE, navigate: target.path });
    return client.focus();
  }
  if (self.clients.openWindow) {
    return self.clients.openWindow(target.href);
  }
  return null;
}
