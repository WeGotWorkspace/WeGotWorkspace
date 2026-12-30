import type { ShellFillStatus } from "./sw-shell-fill";

/**
 * Page ↔ worker messages for the background fill (#3275).
 *
 * - `{ type, action: "start", loaded }`: the page loaded or a worker took control; fill what is
 *   missing, the URLs the page already loaded first. The worker keeps a run
 *   alive with the message event, so the page nudges again while the fill is
 *   not done (a browser stops a worker whose event stays open too long).
 * - `{ type, action: "status" }` with a `MessagePort`: the worker answers on
 *   the port with a `ShellFillStatus`. Tests (and later UI) use this to see
 *   whether every app opens offline yet.
 */
export const WGW_SHELL_FILL_MESSAGE = "wgw-shell-fill";

export type ShellFillMessage =
  | { type: typeof WGW_SHELL_FILL_MESSAGE; action: "start"; loaded: string[] }
  | { type: typeof WGW_SHELL_FILL_MESSAGE; action: "status" };

export function parseShellFillMessage(data: unknown): ShellFillMessage | null {
  if (typeof data !== "object" || data === null) return null;
  const message = data as { type?: unknown; action?: unknown; loaded?: unknown };
  if (message.type !== WGW_SHELL_FILL_MESSAGE) return null;
  if (message.action === "status") return { type: WGW_SHELL_FILL_MESSAGE, action: "status" };
  if (message.action !== "start") return null;
  const loaded = Array.isArray(message.loaded)
    ? message.loaded.filter((url): url is string => typeof url === "string").slice(0, 500)
    : [];
  return { type: WGW_SHELL_FILL_MESSAGE, action: "start", loaded };
}

/** When the page first nudges after load, and how often it nudges again until done. */
export const SHELL_FILL_NUDGE = { firstDelayMs: 10_000, everyMs: 60_000 } as const;

type WorkerLike = { postMessage(message: unknown, transfer?: Transferable[]): void };

type ContainerLike = {
  readonly controller: WorkerLike | null;
  addEventListener(type: "controllerchange", listener: () => void): void;
};

type PageLike = Pick<Window, "addEventListener" | "setTimeout" | "setInterval" | "clearInterval">;

/** Ask the controlling worker how far the fill is; null without a worker or answer. */
export function askShellFillStatus(
  worker: WorkerLike | null,
  timeoutMs = 5_000,
): Promise<ShellFillStatus | null> {
  if (!worker) return Promise.resolve(null);
  return new Promise((resolve) => {
    const channel = new MessageChannel();
    const timer = setTimeout(() => {
      channel.port1.close();
      resolve(null);
    }, timeoutMs);
    channel.port1.onmessage = (event: MessageEvent) => {
      clearTimeout(timer);
      channel.port1.close();
      resolve(event.data as ShellFillStatus);
    };
    worker.postMessage({ type: WGW_SHELL_FILL_MESSAGE, action: "status" }, [channel.port2]);
  });
}

/** Same-origin files (no API calls) this page has loaded so far, without their query. */
export function loadedAssetUrls(
  entries: readonly { name: string }[],
  origin: string,
  apiPrefix = "/api/",
): string[] {
  const urls = new Set<string>();
  for (const { name } of entries) {
    if (!name.startsWith(`${origin}/`)) continue;
    const url = new URL(name);
    if (url.pathname.startsWith(apiPrefix)) continue;
    urls.add(`${url.origin}${url.pathname}`);
  }
  return [...urls];
}

/**
 * Nudge the worker to fill in the background: at once when a worker controls
 * the page, else once load has settled; again every minute and when the
 * connection returns, until it reports done.
 * A nudge is a message to the worker, not a request to the host.
 */
export function startShellFillNudges(
  container: ContainerLike,
  page: PageLike,
  loaded: () => string[],
): void {
  let done = false;
  let interval: number | null = null;
  const nudge = () => {
    const worker = container.controller;
    if (done || !worker) return;
    worker.postMessage({ type: WGW_SHELL_FILL_MESSAGE, action: "start", loaded: loaded() });
    void askShellFillStatus(worker).then((status) => {
      if (!status?.done) return;
      done = true;
      if (interval !== null) page.clearInterval(interval);
      interval = null;
    });
  };
  // One timer at most: nudge every minute until the worker reports done.
  const keepNudging = () => {
    if (!done && interval === null) interval = page.setInterval(nudge, SHELL_FILL_NUDGE.everyMs);
  };
  // This module loads on demand, so the worker may already control the page by now
  // (and its controllerchange has passed): nudge at once then, so the page's own
  // files are stored without waiting. Otherwise nudge once load has settled.
  if (container.controller) {
    nudge();
    keepNudging();
  } else {
    page.setTimeout(() => {
      nudge();
      keepNudging();
    }, SHELL_FILL_NUDGE.firstDelayMs);
  }
  // A first visit gets its worker after load, and an update brings a new worker whose
  // chunks are not cached yet: nudge as soon as it takes control (the page's own files
  // are stored at once; the rest follows at the pace).
  container.addEventListener("controllerchange", () => {
    done = false;
    nudge();
    keepNudging();
  });
  page.addEventListener("online", nudge);
}
