/**
 * A server that accepts the connection but never answers leaves a request hanging
 * for minutes. Past this time without response headers the request fails like a
 * request that never reached the server, so offline code falls back (#3194).
 * Only the wait for headers is timed: a long download keeps streaming its body.
 */
export const RESPONSE_HEADERS_TIMEOUT_MS = 60_000;

/** The error a timed-out request rejects with; offline code reads it as a network failure. */
export function responseHeadersTimeoutError(): DOMException {
  return new DOMException("The server did not answer in time", "NetworkError");
}

/**
 * Runs `send` with a signal that aborts when no response headers arrive within
 * `timeoutMs`. The caller's own signal still aborts the request and its body.
 */
export function withResponseHeadersTimeout(
  send: (init: RequestInit) => Promise<Response>,
  init: RequestInit,
  timeoutMs: number = RESPONSE_HEADERS_TIMEOUT_MS,
): Promise<Response> {
  const outer = init.signal ?? undefined;
  if (outer?.aborted) return send(init);
  const controller = new AbortController();
  outer?.addEventListener("abort", () => controller.abort(outer.reason), { once: true });
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  return send({ ...init, signal: controller.signal }).then(
    (res) => {
      clearTimeout(timer);
      return res;
    },
    (error: unknown) => {
      clearTimeout(timer);
      throw timedOut ? responseHeadersTimeoutError() : error;
    },
  );
}
