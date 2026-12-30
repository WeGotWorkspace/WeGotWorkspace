/**
 * The sentence of an error body: RFC 9457 `detail` (#3142), else `error`, which only the
 * non-REST bodies still use (OAuth on the MCP sign-in, the installer result). Null when the
 * body says nothing. Classify on status and `code`.
 */
export function apiErrorText(body: unknown): string | null {
  if (!body || typeof body !== "object") return null;
  const { detail, error } = body as { detail?: unknown; error?: unknown };
  for (const candidate of [detail, error]) {
    if (typeof candidate === "string" && candidate.trim() !== "") return candidate.trim();
  }
  return null;
}
