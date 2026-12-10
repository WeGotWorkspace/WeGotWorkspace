/** Message type `workbox-window` posts to a waiting worker from `updateSW(true)`. */
export const SW_SKIP_WAITING_MESSAGE = "SKIP_WAITING";

/** True when a page asked the waiting worker to take over. */
export function isSkipWaitingMessage(data: unknown): boolean {
  return (
    typeof data === "object" &&
    data !== null &&
    (data as { type?: unknown }).type === SW_SKIP_WAITING_MESSAGE
  );
}

type SkipWaitingScope = {
  addEventListener(type: "message", listener: (event: { data?: unknown }) => void): void;
  skipWaiting(): Promise<void>;
};

/**
 * Let a page activate the waiting worker. With `injectManifest` the custom worker
 * has to answer `updateSW(true)` itself; without it a new version waits until every
 * tab closes and reloads keep serving the old precached bundle (#2756).
 */
export function installSkipWaitingHandler(scope: SkipWaitingScope): void {
  scope.addEventListener("message", (event) => {
    if (isSkipWaitingMessage(event.data)) void scope.skipWaiting();
  });
}
