// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  SW_REFRESHING_KEY,
  SW_RELOAD_CHECK_MS,
  SW_RELOAD_IDLE_MS,
  pageGuardsExit,
  startServiceWorkerUpdates,
} from "@/lib/offline/core/sw-update";

type Options = {
  onNeedRefresh?: () => void;
  onNeedReload?: () => void;
  onRegisteredSW?: (url: string, registration: ServiceWorkerRegistration | undefined) => void;
};

function fakePage() {
  const target = new EventTarget();
  const doc = Object.assign(new EventTarget(), {
    visibilityState: "visible" as DocumentVisibilityState,
    createEvent: (type: string) => document.createEvent(type),
  });
  const reload = vi.fn();
  const win = {
    addEventListener: target.addEventListener.bind(target),
    removeEventListener: target.removeEventListener.bind(target),
    dispatchEvent: target.dispatchEvent.bind(target),
    document: doc,
    location: { reload },
    sessionStorage: window.sessionStorage,
    setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms),
    setInterval: (fn: () => void, ms: number) => setInterval(fn, ms),
    clearInterval: (id: number) => clearInterval(id),
  } as unknown as Window;

  let guarded = false;
  let trustedLeaveAttempts = 0;
  win.addEventListener("beforeunload", (event) => {
    if (!guarded) return;
    if (event.isTrusted) trustedLeaveAttempts += 1;
    event.preventDefault();
  });

  const setHidden = (hidden: boolean) => {
    doc.visibilityState = hidden ? "hidden" : "visible";
    doc.dispatchEvent(new Event("visibilitychange"));
  };
  return {
    win,
    reload,
    setGuarded: (value: boolean) => {
      guarded = value;
    },
    setHidden,
    input: () => win.dispatchEvent(new Event("pointerdown")),
    trustedLeaveAttempts: () => trustedLeaveAttempts,
  };
}

function start(page: ReturnType<typeof fakePage>, isLocalPreview = false) {
  let options: Options = {};
  const updateSW = vi.fn(async () => undefined);
  startServiceWorkerUpdates({
    win: page.win,
    isLocalPreview,
    registerSW: (registered) => {
      options = registered;
      return updateSW;
    },
  });
  return { options, updateSW };
}

describe("service worker updates", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    window.sessionStorage.clear();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("reloads at once when nothing guards the page, and only once", () => {
    const page = fakePage();
    const { options } = start(page);
    // workbox adds a listener per update it saw, so the call repeats.
    options.onNeedReload!();
    options.onNeedReload!();
    options.onNeedReload!();
    expect(page.reload).toHaveBeenCalledTimes(1);
  });

  it("never reloads during a call, then reloads once when the call is over and the page is idle", () => {
    const page = fakePage();
    const { options } = start(page);
    page.setGuarded(true);
    for (let i = 0; i < 3; i += 1) {
      options.onNeedReload!();
      vi.advanceTimersByTime(60_000);
    }
    expect(page.reload).not.toHaveBeenCalled();

    page.setGuarded(false);
    vi.advanceTimersByTime(SW_RELOAD_CHECK_MS);
    expect(page.reload).toHaveBeenCalledTimes(1);

    options.onNeedReload!();
    vi.advanceTimersByTime(10 * 60_000);
    expect(page.reload).toHaveBeenCalledTimes(1);
  });

  it("waits while the user keeps using the page after the call, until it goes to the background", () => {
    const page = fakePage();
    const { options } = start(page);
    page.setGuarded(true);
    options.onNeedReload!();
    page.setGuarded(false);
    for (let i = 0; i < 10; i += 1) {
      page.input();
      vi.advanceTimersByTime(SW_RELOAD_IDLE_MS / 2);
    }
    expect(page.reload).not.toHaveBeenCalled();

    page.setHidden(true);
    expect(page.reload).toHaveBeenCalledTimes(1);
  });

  it("does not reload a hidden page that is still in a call", () => {
    const page = fakePage();
    const { options } = start(page);
    page.setGuarded(true);
    options.onNeedReload!();
    page.setHidden(true);
    vi.advanceTimersByTime(60_000);
    expect(page.reload).not.toHaveBeenCalled();
  });

  it("asks the guards with an untrusted event, so no real leave attempt is counted", () => {
    const page = fakePage();
    const { options } = start(page);
    page.setGuarded(true);
    options.onNeedReload!();
    vi.advanceTimersByTime(60_000);
    expect(page.trustedLeaveAttempts()).toBe(0);
  });

  it("activates a waiting worker once per load", () => {
    const page = fakePage();
    const { options, updateSW } = start(page);
    options.onNeedRefresh!();
    options.onNeedRefresh!();
    expect(updateSW).toHaveBeenCalledTimes(1);
    expect(window.sessionStorage.getItem(SW_REFRESHING_KEY)).toBe("1");
  });

  it("activates a worker that starts waiting while a reload waits for the call to end", () => {
    const page = fakePage();
    const { options, updateSW } = start(page);
    const registration = { waiting: null as ServiceWorker | null };
    options.onRegisteredSW!("sw.js", registration as unknown as ServiceWorkerRegistration);
    page.setGuarded(true);
    options.onNeedRefresh!();
    options.onNeedReload!();
    expect(updateSW).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(SW_RELOAD_CHECK_MS);
    expect(updateSW).toHaveBeenCalledTimes(1);
    registration.waiting = {} as ServiceWorker;
    vi.advanceTimersByTime(SW_RELOAD_CHECK_MS);
    expect(updateSW).toHaveBeenCalledTimes(2);
    expect(page.reload).not.toHaveBeenCalled();
  });

  it("clears the activation flag after the next load settles", () => {
    window.sessionStorage.setItem(SW_REFRESHING_KEY, "1");
    start(fakePage());
    vi.advanceTimersByTime(10_000);
    expect(window.sessionStorage.getItem(SW_REFRESHING_KEY)).toBeNull();
  });

  it("does nothing on local preview", () => {
    const page = fakePage();
    const { options, updateSW } = start(page, true);
    options.onNeedRefresh!();
    options.onNeedReload!();
    expect(updateSW).not.toHaveBeenCalled();
    expect(page.reload).not.toHaveBeenCalled();
  });
});

describe("pageGuardsExit", () => {
  it("is false with no guard and true for preventDefault or a legacy return value", () => {
    const target = new EventTarget();
    const win = Object.assign(target, { document }) as unknown as Window;
    expect(pageGuardsExit(win)).toBe(false);

    const legacy = (event: Event) => {
      (event as BeforeUnloadEvent).returnValue = "Leave?";
    };
    win.addEventListener("beforeunload", legacy);
    expect(pageGuardsExit(win)).toBe(true);
    win.removeEventListener("beforeunload", legacy);

    win.addEventListener("beforeunload", (event) => event.preventDefault());
    expect(pageGuardsExit(win)).toBe(true);
  });
});
