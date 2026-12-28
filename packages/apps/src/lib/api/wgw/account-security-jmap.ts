import { wgwApiBaseUrl, wgwFetch } from "@/lib/api/wgw/http";
import { WgwRequestError } from "@/lib/api/wgw/request-error";
import {
  ACCOUNT_SECURITY_CAPABILITY,
  JmapClient,
  JmapMethodError,
  JmapRequestError,
} from "@/lib/jmap-client";
import type { JmapSetError } from "@/lib/jmap-client";

/**
 * The account-security JMAP types (#3229): AppPassword, Device and McpGrant, the
 * caller's own credentials. Settings reads and revokes them here; sign-in, token
 * issue and the password check stay HTTP.
 */
export type AccountSecurityType = "AppPassword" | "Device" | "McpGrant";

const USING = ["urn:ietf:params:jmap:core", ACCOUNT_SECURITY_CAPABILITY];

/** A SetError of these types: `code` keeps the API code, `retryAfter` comes with `rateLimit`. */
export type AccountSecuritySetError = JmapSetError & { code?: string; retryAfter?: number };

export type AccountSecuritySetResult<T> = {
  created: Record<string, T>;
  destroyed: string[];
  notCreated: Record<string, AccountSecuritySetError>;
  notDestroyed: Record<string, AccountSecuritySetError>;
};

function toApiRelativePath(input: string): string {
  const base = wgwApiBaseUrl();
  const url = new URL(input, globalThis.location?.origin ?? "http://localhost");
  const path = url.pathname + url.search;
  return path.startsWith(base) ? path.slice(base.length) : path;
}

let cachedClient: JmapClient | null = null;

/** The shared client; the session is fetched once per page. */
function accountSecurityClient(): JmapClient {
  if (!cachedClient) {
    cachedClient = new JmapClient({
      sessionUrl: "/jmap/session",
      fetch: (input, init) => wgwFetch(toApiRelativePath(input), init ?? {}),
    });
  }
  return cachedClient;
}

/** Test-only: drop the memoized client (and its session). */
export function resetAccountSecurityJmapClientForTests(): void {
  cachedClient = null;
}

/**
 * A JMAP failure as the `WgwRequestError` the REST call threw, so callers keep
 * classifying on `status` and `code`. A fetch that never reached the server
 * (offline) is passed on as it is.
 */
function asRequestError(error: unknown, label: string): unknown {
  if (error instanceof JmapRequestError) {
    const body = (error.detail ?? {}) as { code?: unknown };
    const code = typeof body.code === "string" ? body.code : error.problemType;
    return new WgwRequestError(
      `${label} failed (${error.status ?? 502})`,
      error.status ?? 502,
      code,
    );
  }
  if (error instanceof JmapMethodError) {
    const status = error.errorType === "serverFail" ? 500 : 400;
    return new WgwRequestError(
      `${label} failed: ${error.errorType}`,
      status,
      error.errorType,
      error.args.description,
    );
  }
  return error;
}

async function call<T>(
  method: string,
  args: Record<string, unknown>,
  opts?: { signal?: AbortSignal },
): Promise<T> {
  const client = accountSecurityClient();
  try {
    if (!client.isConnected) await client.connect();
    const accountId = client.primaryAccountId(ACCOUNT_SECURITY_CAPABILITY);
    return await client.call<T>(
      method,
      { accountId, ...args },
      { using: USING, ...(opts?.signal ? { signal: opts.signal } : {}) },
    );
  } catch (error) {
    throw asRequestError(error, method);
  }
}

/**
 * The caller's records of one type, newest first: one `query` for a page and its
 * `get` in the same request (#3134 paging: `position`/`limit` in, `total` out).
 * The lists are small (at most 50 app passwords), so one page of 100 holds them.
 */
export async function listAccountSecurity<T>(
  type: AccountSecurityType,
  opts?: { signal?: AbortSignal; limit?: number },
): Promise<T[]> {
  const client = accountSecurityClient();
  try {
    if (!client.isConnected) await client.connect();
    const accountId = client.primaryAccountId(ACCOUNT_SECURITY_CAPABILITY);
    const response = await client.request(
      [
        [`${type}/query`, { accountId, position: 0, limit: opts?.limit ?? 100 }, "q"],
        [
          `${type}/get`,
          { accountId, "#ids": { resultOf: "q", name: `${type}/query`, path: "/ids" } },
          "g",
        ],
      ],
      USING,
      opts?.signal ? { signal: opts.signal } : undefined,
    );
    for (const [name, args, id] of response.methodResponses) {
      if (name === "error") {
        throw new JmapMethodError(
          id === "q" ? `${type}/query` : `${type}/get`,
          id,
          args as { type: string; description?: string },
        );
      }
    }
    const get = response.methodResponses.find(([, , id]) => id === "g");
    const list = (get?.[1] as { list?: T[] } | undefined)?.list;
    return Array.isArray(list) ? list : [];
  } catch (error) {
    throw asRequestError(error, `${type}/get`);
  }
}

/** One `Foo/set`. Item failures come back in `notCreated` / `notDestroyed`. */
export async function setAccountSecurity<T>(
  type: AccountSecurityType,
  args: { create?: Record<string, unknown>; destroy?: string[] },
  opts?: { signal?: AbortSignal },
): Promise<AccountSecuritySetResult<T>> {
  const answer = await call<Partial<AccountSecuritySetResult<T>>>(`${type}/set`, args, opts);
  return {
    created: answer.created ?? {},
    destroyed: answer.destroyed ?? [],
    notCreated: answer.notCreated ?? {},
    notDestroyed: answer.notDestroyed ?? {},
  };
}

/** The HTTP status the REST route answered for this SetError, so callers keep their checks. */
export function setErrorStatus(error: AccountSecuritySetError): number {
  switch (error.type) {
    case "forbidden":
      return 403;
    case "notFound":
      return 404;
    case "rateLimit":
      return 429;
    case "overQuota":
      return 422;
    case "invalidProperties":
      return error.code === "mfa_code_required" || error.code === "app_password_scope_invalid"
        ? 422
        : 400;
    default:
      return 500;
  }
}
