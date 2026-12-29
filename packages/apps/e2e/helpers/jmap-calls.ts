import type { Request } from "@playwright/test";

/** The JMAP method names a `POST /api/v1/jmap` request carries; empty for any other request. */
export function jmapMethodNames(request: Request): string[] {
  if (request.method() !== "POST" || new URL(request.url()).pathname !== "/api/v1/jmap") return [];
  try {
    const body = JSON.parse(request.postData() ?? "{}") as { methodCalls?: [string][] };
    return (body.methodCalls ?? []).map((call) => call[0]);
  } catch {
    return [];
  }
}

/** True when the request is a JMAP call that includes `method` (e.g. `UserSettings/get`). */
export function isJmapCall(request: Request, method: string): boolean {
  return jmapMethodNames(request).includes(method);
}
