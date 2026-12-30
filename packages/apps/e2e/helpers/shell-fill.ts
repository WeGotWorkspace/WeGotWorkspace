// The service worker's background fill (#3275), seen from a page: ask how far
// it is, wait for it, and read what the precache holds.
import { expect, type Page } from "@playwright/test";

export type ShellFillStatusView = {
  state: string;
  done: boolean;
  cached: number;
  total: number;
  missing: number;
  fetched: number;
};

/** Asks the controlling worker over a message port; null without a worker. */
export function shellFillStatus(page: Page): Promise<ShellFillStatusView | null> {
  return page.evaluate(
    () =>
      new Promise<ShellFillStatusView | null>((resolve) => {
        const worker = navigator.serviceWorker?.controller;
        if (!worker) return resolve(null);
        const channel = new MessageChannel();
        const timer = setTimeout(() => resolve(null), 5_000);
        channel.port1.onmessage = (event) => {
          clearTimeout(timer);
          resolve(event.data as ShellFillStatusView);
        };
        worker.postMessage({ type: "wgw-shell-fill", action: "status" }, [channel.port2]);
      }),
  );
}

export async function waitForWorkerControl(page: Page): Promise<void> {
  await page.waitForFunction(() => navigator.serviceWorker?.controller != null, undefined, {
    timeout: 60_000,
  });
}

/** Waits until the worker reports every manifest entry cached. */
export async function waitForShellFillDone(page: Page, timeout = 5 * 60_000): Promise<void> {
  await expect
    .poll(async () => (await shellFillStatus(page))?.done ?? false, {
      timeout,
      intervals: [2_000],
      message: "the background fill reports done",
    })
    .toBe(true);
}

/** Pathnames in the worker's precache. */
export function precachedPaths(page: Page): Promise<string[]> {
  return page.evaluate(async () => {
    const paths = new Set<string>();
    for (const name of await caches.keys()) {
      if (!name.includes("precache")) continue;
      for (const request of await (await caches.open(name)).keys()) {
        paths.add(new URL(request.url).pathname);
      }
    }
    return [...paths];
  });
}
