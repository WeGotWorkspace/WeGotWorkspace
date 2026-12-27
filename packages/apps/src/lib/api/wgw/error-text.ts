/**
 * The sentence of an API error body: RFC 9457 `detail` (#3142), else the older `error`, else
 * the realtime routes' `message`. Null when the body says nothing. Classify on status and `code`.
 */
export function apiErrorText(body: unknown): string | null {
  if (!body || typeof body !== "object") return null;
  const { detail, error, message } = body as {
    detail?: unknown;
    error?: unknown;
    message?: unknown;
  };
  for (const candidate of [detail, error, message]) {
    if (typeof candidate === "string" && candidate.trim() !== "") return candidate.trim();
  }
  return null;
}
