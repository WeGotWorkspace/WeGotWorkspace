import { isApiError } from "@/lib/api/api-error";
import { toApiRelativePath } from "@/lib/api/wgw/wgw-jmap-client";
import { wgwFetch } from "@/lib/api/wgw/http";
import { WgwRequestError } from "@/lib/api/wgw/request-error";
import { JmapClient } from "@/lib/jmap-client/core/JmapClient";
import { JmapMethodError, JmapRequestError } from "@/lib/jmap-client/core/errors";
import type { JmapInvocation, JmapSetError } from "@/lib/jmap-client/core/types";

/**
 * Calendar's extras over JMAP (#3228): the scheduling inbox
 * (`urn:wgw:jmap:calendar-inbox`) and the calendar settings
 * (`urn:wgw:jmap:calendar-settings`: subscriptions, working hours, availability
 * settings, reply mailbox, invitee directory). Failures leave as
 * `WgwRequestError` with the HTTP status the REST routes answered, so the
 * offline outbox and the settings panes classify them as before.
 */
export const CALENDAR_INBOX_CAPABILITY = "urn:wgw:jmap:calendar-inbox";
export const CALENDAR_SETTINGS_CAPABILITY = "urn:wgw:jmap:calendar-settings";
export const SETTINGS_SINGLETON_ID = "singleton";

const CORE_CAPABILITY = "urn:ietf:params:jmap:core";

export type CalendarExtrasCapability =
  typeof CALENDAR_INBOX_CAPABILITY | typeof CALENDAR_SETTINGS_CAPABILITY;

type Args = Record<string, unknown>;

let cachedClient: JmapClient | null = null;

/** One client per page; its session is fetched once. */
function calendarExtrasClient(): JmapClient {
  cachedClient ??= new JmapClient({
    sessionUrl: "/jmap/session",
    fetch: (input, init) => wgwFetch(toApiRelativePath(input), init ?? {}),
  });
  return cachedClient;
}

/** Test-only: drop the memoized client (and its session). */
export function resetCalendarExtrasJmapClientForTests(): void {
  cachedClient = null;
}

/**
 * Send `calls` in one request, each with the account of `capability`. A
 * back-reference names an earlier call by its index (`c0`, `c1`, ...). Returns
 * the response arguments in order; a method error throws.
 */
export async function calendarExtrasRequest(
  capability: CalendarExtrasCapability,
  calls: readonly (readonly [string, Args])[],
): Promise<Args[]> {
  try {
    const client = calendarExtrasClient();
    if (!client.isConnected) await client.connect();
    const accountId = client.session.primaryAccounts[capability];
    if (!accountId) {
      throw new WgwRequestError(`This account has no ${capability}`, 403, "forbidden");
    }
    const invocations: JmapInvocation[] = calls.map(([name, args], index) => [
      name,
      { accountId, ...args },
      `c${index}`,
    ]);
    const response = await client.request(invocations, [CORE_CAPABILITY, capability]);
    return response.methodResponses.map(([name, args, callId]) => {
      if (name === "error") {
        const method = calls[Number(callId.slice(1))]?.[0] ?? name;
        throw new JmapMethodError(method, callId, args as JmapSetError);
      }
      return args as Args;
    });
  } catch (error) {
    throw calendarExtrasError(error);
  }
}

/** One call; its response arguments. */
export async function calendarExtrasCall(
  capability: CalendarExtrasCapability,
  name: string,
  args: Args,
): Promise<Args> {
  const [response] = await calendarExtrasRequest(capability, [[name, args]]);
  return response ?? {};
}

/** The REST status a JMAP error type stands for. `code` tells a bad body (400) from a refusal (422). */
export function statusOfJmapError(type: string, code?: string): number {
  switch (type) {
    case "notFound":
    case "accountNotFound":
      return 404;
    case "forbidden":
    case "unknownCapability":
      return 403;
    case "rateLimit":
    case "serverUnavailable":
      return 429;
    case "stateMismatch":
      return 409;
    case "tooLarge":
      return 413;
    case "invalidArguments":
    case "invalidProperties":
    case "invalidPatch":
    case "singleton":
      if (code === "alreadyExists") return 409;
      return code === undefined || code === "bad_request" || code === "invalidProperties"
        ? 400
        : 422;
    default:
      return 500;
  }
}

/** A JMAP SetError (or method error arguments) as the error the REST call threw. */
export function setErrorToRequestError(setError: JmapSetError, fallback: string): WgwRequestError {
  const rawCode = setError["wgw:code"] ?? setError.code;
  const code = typeof rawCode === "string" ? rawCode : undefined;
  const description = typeof setError.description === "string" ? setError.description : undefined;
  return new WgwRequestError(
    description ?? `${fallback} (${setError.type})`,
    statusOfJmapError(setError.type, code),
    code ?? setError.type,
    description,
  );
}

/** Seconds a `rateLimit` / `serverUnavailable` asks to wait, when it says. */
export function retryAfterOf(setError: JmapSetError): number | null {
  const seconds = setError.retryAfter;
  return typeof seconds === "number" && seconds > 0 ? seconds : null;
}

/**
 * A JMAP failure as the `WgwRequestError` the REST call threw. A fetch that never
 * reached the server (offline) passes as it is, so the offline queue still sees it.
 */
export function calendarExtrasError(error: unknown): unknown {
  if (isApiError(error)) return error;
  if (error instanceof JmapRequestError) {
    return new WgwRequestError(error.message, error.status ?? 502, error.problemType);
  }
  if (error instanceof JmapMethodError) {
    return Object.assign(setErrorToRequestError(error.args as JmapSetError, error.message), {
      jmapError: error.args,
    });
  }
  return error;
}

/** The JMAP error arguments behind a converted failure, when there were any. */
export function jmapErrorOf(error: unknown): JmapSetError | null {
  const args = (error as { jmapError?: unknown } | null)?.jmapError;
  return args && typeof args === "object" ? (args as JmapSetError) : null;
}
