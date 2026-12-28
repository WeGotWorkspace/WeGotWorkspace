/** The URL the reachability probe asks; `null` falls back to the app's own base URL. */
let resolveProbeUrl: (() => string | null) | null = null;

/**
 * The API registers its health URL here, so the probe asks the server itself and not
 * the app shell, which the web server or the service worker can still serve while
 * the API is down (#3194).
 */
export function setReachabilityProbeUrl(resolve: (() => string | null) | null): void {
  resolveProbeUrl = resolve;
}

/** The registered probe URL, or `null` when none is registered or the API is not live. */
export function registeredReachabilityProbeUrl(): string | null {
  return resolveProbeUrl?.() ?? null;
}
