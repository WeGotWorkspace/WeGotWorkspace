import { wgwApiBaseUrl, wgwFetch } from "@/lib/api/wgw/http";
import { WgwRequestError } from "@/lib/api/wgw/request-error";
import {
  ACCOUNT_SECURITY_CAPABILITY,
  JmapClient,
  JmapMethodError,
  JmapRequestError,
} from "@/lib/jmap-client";
import type { JmapSetError } from "@/lib/jmap-client";
import {
  AppPasswordThrottledError,
  type AppPasswordCreated,
  type AppPasswordCreateInput,
} from "@/lib/api/wgw/app-passwords";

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

/** Pages a list may take before it is refused (5,000 rows at the default limit). */
const MAX_PAGES = 50;

/**
 * The caller's records of one type, newest first, one page per request: a
 * `query` for the page and its `get` in the same request (#3134 paging:
 * `position`/`limit` in, `total` out). Pages follow until `total` is reached;
 * the lists are small, so this is one request almost always.
 */
export async function listAccountSecurity<T>(
  type: AccountSecurityType,
  opts?: { signal?: AbortSignal; limit?: number },
): Promise<T[]> {
  const client = accountSecurityClient();
  const limit = opts?.limit ?? 100;
  try {
    if (!client.isConnected) await client.connect();
    const accountId = client.primaryAccountId(ACCOUNT_SECURITY_CAPABILITY);
    const rows: T[] = [];
    // A hard stop, so a server that keeps answering a larger total cannot loop forever; reaching
    // it throws rather than returning a silently cut list.
    for (let page = 0; ; page += 1) {
      if (page === MAX_PAGES) {
        throw new Error(`${type}/query: more than ${MAX_PAGES} pages; refusing a partial list`);
      }
      const response = await client.request(
        [
          [`${type}/query`, { accountId, position: rows.length, limit }, "q"],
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
      const query = response.methodResponses.find(([, , id]) => id === "q")?.[1] as
        { ids?: unknown[]; total?: number } | undefined;
      const list = (
        response.methodResponses.find(([, , id]) => id === "g")?.[1] as { list?: T[] } | undefined
      )?.list;
      const pageRows = Array.isArray(list) ? list : [];
      rows.push(...pageRows);
      const total = typeof query?.total === "number" ? query.total : rows.length;
      if (pageRows.length === 0 || (query?.ids?.length ?? 0) === 0 || rows.length >= total) break;
    }
    return rows;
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

/**
 * Revokes one record at once. Already gone (another tab, another device) is what the user
 * asked for; any other refusal throws, as the REST route did.
 */
export async function destroyAccountSecurity(
  type: AccountSecurityType,
  id: string,
  opts?: { signal?: AbortSignal },
): Promise<void> {
  const answer = await setAccountSecurity(type, { destroy: [id] }, opts);
  const refused = answer.notDestroyed[id];
  if (refused && refused.type !== "notFound") {
    throw new WgwRequestError(
      `${type}/set destroy ${id} failed: ${refused.type}`,
      setErrorStatus(refused),
      refused.code ?? refused.type,
    );
  }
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

/** The error a refused `AppPassword/set` create throws: 429 carries `retryAfter`, the rest status + code. */
export function appPasswordSetFailure(error: AccountSecuritySetError): WgwRequestError {
  const status = setErrorStatus(error);
  const code = error.code ?? error.type;
  const message = `AppPassword/set create failed (${status}): ${error.description ?? error.type}`;
  if (status === 429) {
    const seconds = Number(error.retryAfter);
    return new AppPasswordThrottledError(
      message,
      Number.isFinite(seconds) && seconds > 0 ? seconds : null,
      code,
    );
  }
  return new WgwRequestError(message, status, code, error.description);
}

/** One `AppPassword/set` create: the new password with its secret, or the refusal as an error. */
export async function createAppPassword(
  input: AppPasswordCreateInput,
): Promise<AppPasswordCreated> {
  const answer = await setAccountSecurity<AppPasswordCreated>("AppPassword", {
    create: { new: input },
  });
  const created = answer.created.new;
  if (created) return created;
  throw appPasswordSetFailure(
    answer.notCreated.new ?? { type: "serverFail", description: "No answer for the create." },
  );
}
