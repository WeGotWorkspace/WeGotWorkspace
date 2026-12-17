import { readLoggedOutMarker } from "@/lib/api/wgw/logged-out-marker";
import { fetchVapidPublicKey, subscribePush, unsubscribePush } from "@/lib/api/wgw/notifications";
import { withCrossTabLock } from "@/lib/offline/core/cross-tab-lock";
import {
  currentPushAccount,
  isPushSubscribedByOtherAccount,
  recordPushSubscriber,
} from "@/notifications-core/src/push-subscriber";
import {
  currentPushScope,
  pushScopesToPost,
  readPushScopes,
  rememberPushScope,
  writeSharedDeviceFlag,
} from "@/lib/notifications/push-scope";
import { readStoragePolicyState as storagePolicyState } from "@/lib/offline/core/storage-policy";
import { PUSH_SUBSCRIBE_LOCK } from "@/lib/api/wgw/push-subscribe-lock";

let permissionPrompt: Promise<NotificationPermission> | null = null;

/**
 * A hung subscribe() (Safari outside a user gesture) must not block later
 * retries forever: it bounds both the wait for the lock and a run holding it.
 */
const PUSH_SUBSCRIBE_MAX_WAIT_MS = 15_000;
/** Id of the run allowed to touch the push subscription; 0 once a run timed out. */
let activeRun = 0;
/** Only ever grows, so a timed-out run's id is never handed to a later run. */
let runCounter = 0;
let inTabRun: Promise<unknown> = Promise.resolve();

export function shouldRequestNotificationPermission(permission: string): boolean {
  return permission === "default";
}

/** Test-only: allow Vitest to re-prompt after stubbing Notification. */
export function resetEnsurePushSubscriptionForTests(): void {
  permissionPrompt = null;
  inTabRun = Promise.resolve();
  activeRun = 0;
}

function urlBase64ToUint8Array(base64: string): Uint8Array {
  const padding = "=".repeat((4 - (base64.length % 4)) % 4);
  const raw = atob((base64 + padding).replace(/-/g, "+").replace(/_/g, "/"));
  const output = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) {
    output[i] = raw.charCodeAt(i);
  }
  return output;
}

async function currentPermission(): Promise<NotificationPermission> {
  if (typeof Notification === "undefined") return "denied";
  if (!shouldRequestNotificationPermission(Notification.permission)) {
    return Notification.permission;
  }
  if (!permissionPrompt) {
    permissionPrompt = Notification.requestPermission();
  }
  return permissionPrompt;
}

/**
 * True only when the subscription was made with a different VAPID key.
 * A missing key on either side is unknown, so the subscription stays.
 */
function isSignedForOtherKey(subscription: PushSubscription, currentKey: Uint8Array): boolean {
  const stored = subscription.options?.applicationServerKey;
  if (!stored || currentKey.length === 0) return false;
  const storedBytes = new Uint8Array(stored);
  if (storedBytes.length !== currentKey.length) return true;
  return storedBytes.some((byte, i) => byte !== currentKey[i]);
}

/**
 * Remove the server row first: the DELETE always answers 204, so a failure
 * here is transient and the next app load retries with the old subscription
 * still in place.
 */
async function dropStaleSubscription(
  subscription: PushSubscription,
  isCurrent: () => boolean,
): Promise<void> {
  await unsubscribePush(subscription.endpoint);
  if (!isCurrent()) return;
  await subscription.unsubscribe();
}

/** One run at a time in this tab: an earlier run must not undo a later one. */
function enqueueInTab<T>(task: () => Promise<T>): Promise<T> {
  const run = inTabRun.then(task);
  inTabRun = run.catch(() => undefined);
  return run;
}

/**
 * One subscribe run at a time, in this tab and across tabs. The app starts
 * several runs per load; two runs that both found a stale subscription each
 * replaced it, and the later unsubscribe could drop the earlier run's new
 * subscription, leaving the browser with none. A queued run re-reads the
 * subscription the previous one made and only posts it again. The caller
 * already holds the in-tab queue, so only the cross-tab lock is taken here.
 */
function subscribePushManagerOnce(): Promise<boolean> {
  return withCrossTabLock(PUSH_SUBSCRIBE_LOCK, subscribeWithinLimit, {
    maxWaitMs: PUSH_SUBSCRIBE_MAX_WAIT_MS,
  });
}

/**
 * Run the subscribe work, but give up after the limit so a hung subscribe()
 * releases the Web Lock and the in-tab queue. The abandoned run cannot be
 * cancelled; it checks `isCurrent` after each await and stops touching the
 * subscription once it timed out, a newer run started, or logout began. The
 * /logout page mounts the notifications provider too, so a run can start while
 * logout releases push; it must not post the row or the scope back.
 */
async function subscribeWithinLimit(): Promise<boolean> {
  runCounter += 1;
  const id = runCounter;
  activeRun = id;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => {
      if (activeRun === id) activeRun = 0;
      resolve(false);
    }, PUSH_SUBSCRIBE_MAX_WAIT_MS);
  });
  try {
    const isCurrent = () => activeRun === id && !readLoggedOutMarker();
    return await Promise.race([subscribePushManager(isCurrent), limit]);
  } finally {
    clearTimeout(timer);
  }
}

async function subscribePushManager(isCurrent: () => boolean): Promise<boolean> {
  if (!("serviceWorker" in navigator) || !("PushManager" in window)) return false;
  if (!isCurrent()) return false;
  const key = urlBase64ToUint8Array(await fetchVapidPublicKey());
  if (!isCurrent()) return false;
  const registration = await navigator.serviceWorker.ready;
  if (!isCurrent()) return false;
  // Safari often already has a PushSubscription after permission; subscribe()
  // then throws and used to be swallowed, so VAPID never got an endpoint row.
  // Reuse it unless it was made with another VAPID key: the push service then
  // rejects every send (403), so swap it for one on the current key.
  // Each account on a shared browser gets its own endpoint. Sign-out drops the
  // subscription, but a session that ends without it (refresh expiry) leaves
  // the previous account's subscription and server row behind. Replace it: the
  // old endpoint is then dead, and the server prunes that row once the push
  // service rejects it. Without a record the subscription is kept as-is.
  const account = currentPushAccount();
  let existing = await registration.pushManager.getSubscription();
  if (!isCurrent()) return false;
  if (existing && isSignedForOtherKey(existing, key)) {
    await dropStaleSubscription(existing, isCurrent);
    if (!isCurrent()) return false;
    existing = null;
  } else if (existing && isPushSubscribedByOtherAccount(account)) {
    await existing.unsubscribe();
    if (!isCurrent()) return false;
    existing = null;
  }
  const isNew = existing === null;
  const subscription =
    existing ??
    (await registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: key as BufferSource,
    }));
  if (!isCurrent()) {
    // Logout may already have passed getSubscription(): drop the subscription
    // this run made. One that was already there is left to the logout release.
    // A run that only timed out or was superseded leaves it: a newer run may use it.
    if (isNew && readLoggedOutMarker()) await subscription.unsubscribe().catch(() => undefined);
    return false;
  }
  const scope = currentPushScope();
  // A new endpoint (first subscribe, a swap after a VAPID key change, or a
  // replaced subscription of another account) also carries the scopes the old
  // one had, as `pushsubscriptionchange` does. Scopes describe the installed
  // apps on this device, not the account.
  const scopes = isNew ? pushScopesToPost(await readPushScopes().catch(() => []), scope) : [scope];
  for (const each of scopes) {
    if (!isCurrent()) return false;
    await subscribePush(subscription.toJSON(), each);
    if (!isCurrent()) {
      // The POST landed after logout's DELETE: remove the row it just wrote.
      // A timed-out or superseded run leaves it: a newer run may have posted it.
      if (readLoggedOutMarker())
        await unsubscribePush(subscription.endpoint).catch(() => undefined);
      return false;
    }
  }
  recordPushSubscriber(account);
  // For `pushsubscriptionchange`: the worker cannot tell which app it serves.
  if (scope !== null) await rememberPushScope(scope).catch(() => undefined);
  return true;
}

/**
 * Prompt once while permission is still `default`, then subscribe so VAPID
 * sweep has a `push_subscriptions` row. Denied stays denied — no re-prompt.
 * Returns false when permission is missing or PushManager subscribe/POST fails.
 */
async function dropSubscriptionOnSharedDevice(stillShared: () => boolean): Promise<void> {
  if (!("serviceWorker" in navigator)) return;
  const registration = await navigator.serviceWorker.getRegistration();
  const subscription = await registration?.pushManager.getSubscription();
  if (!subscription || !stillShared()) return;
  // Server row first, as on sign-out: a failed delete leaves the subscription for the next try.
  await unsubscribePush(subscription.endpoint);
  if (!stillShared()) return;
  await subscription.unsubscribe();
}

/** Until "Whose device is this?" is answered the device counts as shared. */
function isSharedDevice(): boolean {
  const state = storagePolicyState();
  return state.profile === "shared" || state.pendingAnswer === true;
}

export function ensurePushPermissionAndSubscribe(): Promise<boolean> {
  // The whole run is queued, and the policy is read once the queue is entered: a run that started
  // while the question was pending must not drop or flag what the own-device run set up after it.
  return enqueueInTab(async () => {
    // A shared device keeps no push subscription: it would outlive the sign-out wipe and deliver
    // the next person's notifications to the previous one's browser (#2642). One made before the
    // device was marked shared is removed, and the worker is told not to make another.
    const shared = isSharedDevice();
    await writeSharedDeviceFlag(shared).catch(() => undefined);
    if (shared) {
      await dropSubscriptionOnSharedDevice(isSharedDevice).catch(() => undefined);
      return false;
    }
    const permission = await currentPermission();
    if (permission !== "granted") return false;
    try {
      return await subscribePushManagerOnce();
    } catch {
      return false;
    }
  });
}
