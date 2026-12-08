/**
 * Tells a request the server refused for good (retrying sends the same bytes and gets the same
 * answer) from a transient failure. The permanent set is explicit and matches the outbox rule
 * (`isPermanentOutboxFailure`: 403, 404) plus 413 and a JMAP limit/not-a-request problem on a 400.
 * Everything else keeps the row: offline (no status), 401 (expired session: retry after sign-in),
 * 408, 429, 5xx.
 */
const REFUSED_METHOD_ERRORS = new Set(["forbidden", "requestTooLarge"]);
const REFUSED_PROBLEMS = /(?:limit|notRequest|notJSON)$/i;
const PERMANENT_STATUSES = new Set([403, 404, 413]);

export function isRefusedRequest(error: unknown): boolean {
  const e = error as { status?: number; problemType?: string; errorType?: string } | null;
  if (!e || typeof e !== "object") return false;
  if (typeof e.errorType === "string") return REFUSED_METHOD_ERRORS.has(e.errorType);
  if (typeof e.status === "number" && PERMANENT_STATUSES.has(e.status)) return true;
  if (e.status === undefined || e.status === 400) {
    return typeof e.problemType === "string" && REFUSED_PROBLEMS.test(e.problemType);
  }
  return false;
}
