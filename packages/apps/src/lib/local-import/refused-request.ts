/**
 * Tells a request the server refused for good (retrying sends the same bytes and gets the same
 * answer) from a transient failure. Transient: offline (no status), 408, 429, 5xx.
 */
const REFUSED_METHOD_ERRORS = new Set(["forbidden", "requestTooLarge", "invalidArguments"]);
const REFUSED_PROBLEMS = /(notRequest|notJSON|limit|requestTooLarge|forbidden)/i;

export function isRefusedRequest(error: unknown): boolean {
  const e = error as { status?: number; problemType?: string; errorType?: string } | null;
  if (!e || typeof e !== "object") return false;
  if (typeof e.errorType === "string" && REFUSED_METHOD_ERRORS.has(e.errorType)) return true;
  if (typeof e.problemType === "string" && REFUSED_PROBLEMS.test(e.problemType)) return true;
  const status = e.status;
  return (
    typeof status === "number" && status >= 400 && status < 500 && status !== 408 && status !== 429
  );
}
