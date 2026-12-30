/**
 * What the page does when a new service worker version is deployed.
 *
 * The waiting worker is asked to take over at once, as before. The page then reloads
 * to run the new build, but never while something guards the page's exit (a Meet
 * call, a Drive upload): a reload there only shows a "Reload site?" prompt. workbox
 * also adds one reload listener per update it sees, and a cancelled reload leaves the
 * page where it was, so every later worker switch used to prompt again, often twice.
 *
 * Now a guarded page waits. Once nothing guards it and it is hidden or the user has
 * left it alone for a moment, it reloads. A page tries to reload at most once.
 */

/** Blocks a DevTools "Update on reload" activation loop; cleared after the next load settles. */
export const SW_REFRESHING_KEY = "wgw-sw-refreshing";
/** How long without input counts as idle, once a reload has had to wait. */
export const SW_RELOAD_IDLE_MS = 10_000;
/** How often a waiting reload looks again. */
export const SW_RELOAD_CHECK_MS = 5_000;
const REFRESHING_FLAG_CLEAR_MS = 10_000;
const INPUT_EVENTS = ["pointerdown", "keydown", "wheel", "touchstart"] as const;

type RegisterSwOptions = {
  immediate?: boolean;
  onNeedRefresh?: () => void;
  onNeedReload?: () => void;
  onRegisteredSW?: (swUrl: string, registration: ServiceWorkerRegistration | undefined) => void;
};

export type ServiceWorkerUpdateEnv = {
  win: Window;
  registerSW: (options: RegisterSwOptions) => (reloadPage?: boolean) => Promise<void>;
  /** Local preview never activates or reloads on its own (avoids reload loops while testing). */
  isLocalPreview: boolean;
  now?: () => number;
};

/**
 * True when a `beforeunload` listener would ask the user before leaving. Asks the
 * listeners with an untrusted event; call it only right before reloading, since an
 * unguarded page also runs its exit listeners (`page-exit.ts`), which must be idempotent.
 * Guard listeners must run before `page-exit.ts`'s `handleBeforeUnload`; otherwise each
 * probe of a guarded page would also run its exit work. Nothing enforces that order.
 */
export function pageGuardsExit(win: Window): boolean {
  let event: Event;
  try {
    event = win.document.createEvent("BeforeUnloadEvent");
    event.initEvent("beforeunload", false, true);
  } catch {
    event = new Event("beforeunload", { cancelable: true });
  }
  // Without a string `returnValue` (no BeforeUnloadEvent), a legacy guard would go unseen.
  if (typeof (event as Partial<BeforeUnloadEvent>).returnValue !== "string") {
    Object.defineProperty(event, "returnValue", { value: "", writable: true });
  }
  win.dispatchEvent(event);
  const returnValue = (event as Partial<BeforeUnloadEvent>).returnValue;
  return event.defaultPrevented || (typeof returnValue === "string" && returnValue !== "");
}

function readStorage(win: Window, key: string): string | null {
  try {
    return win.sessionStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStorage(win: Window, key: string, value: string | null): void {
  try {
    if (value === null) win.sessionStorage.removeItem(key);
    else win.sessionStorage.setItem(key, value);
  } catch {
    // storage unavailable
  }
}

export function startServiceWorkerUpdates(env: ServiceWorkerUpdateEnv): void {
  const { win, isLocalPreview } = env;
  const now = env.now ?? (() => Date.now());
  let reloaded = false;
  let waitingTimer: number | null = null;
  let registration: ServiceWorkerRegistration | undefined;
  let lastInputAt = now();

  // Clear the anti-loop flag after the load settles so a later deploy can activate again.
  if (readStorage(win, SW_REFRESHING_KEY) === "1") {
    win.setTimeout(() => writeStorage(win, SW_REFRESHING_KEY, null), REFRESHING_FLAG_CLEAR_MS);
  }

  const noteInput = () => {
    lastInputAt = now();
  };

  const stopWaiting = () => {
    if (waitingTimer !== null) win.clearInterval(waitingTimer);
    waitingTimer = null;
    for (const type of INPUT_EVENTS) win.removeEventListener(type, noteInput, true);
    win.document.removeEventListener("visibilitychange", onVisibilityChange);
  };

  const reloadNow = () => {
    reloaded = true;
    stopWaiting();
    win.location.reload();
  };

  const pageIsIdle = () =>
    win.document.visibilityState === "hidden" || now() - lastInputAt >= SW_RELOAD_IDLE_MS;

  /** A reload that had to wait goes ahead once the page is idle and nothing guards it. */
  const retryReload = () => {
    // workbox-window stops listening once it sees an external update, so later deploys
    // raise no event: look for the waiting worker here and activate it.
    if (!isLocalPreview && registration?.waiting) void updateSW(true);
    if (reloaded || !pageIsIdle() || pageGuardsExit(win)) return;
    reloadNow();
  };

  function onVisibilityChange() {
    if (win.document.visibilityState === "hidden") retryReload();
  }

  const waitToReload = () => {
    if (waitingTimer !== null) return;
    lastInputAt = now();
    for (const type of INPUT_EVENTS) {
      win.addEventListener(type, noteInput, { capture: true, passive: true });
    }
    win.document.addEventListener("visibilitychange", onVisibilityChange);
    waitingTimer = win.setInterval(retryReload, SW_RELOAD_CHECK_MS);
  };

  /** workbox calls this once per update listener it added; all but the first are no-ops. */
  const requestReload = () => {
    if (isLocalPreview || reloaded) return;
    if (waitingTimer !== null) return;
    if (pageGuardsExit(win)) waitToReload();
    else reloadNow();
  };

  const updateSW = env.registerSW({
    immediate: true,
    onNeedReload: requestReload,
    onRegisteredSW: (_url, registered) => {
      registration = registered;
    },
    /**
     * Activate the waiting worker once. Reloading alone never skipWaiting()s, so
     * production used to loop. sessionStorage blocks DevTools "Update on reload" spins.
     */
    onNeedRefresh() {
      if (isLocalPreview) return;
      if (readStorage(win, SW_REFRESHING_KEY) === "1") return;
      writeStorage(win, SW_REFRESHING_KEY, "1");
      void updateSW(true);
    },
  });
}
