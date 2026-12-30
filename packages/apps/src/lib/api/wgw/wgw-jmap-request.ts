import { wgwApiBaseUrl, wgwFetch } from "@/lib/api/wgw/http";
import { WgwRequestError } from "@/lib/api/wgw/request-error";
import {
  JmapClient,
  JmapRequestError,
  type JmapInvocation,
  type JmapMethodErrorArgs,
} from "@/lib/jmap-client";

/** A JMAP URL from the session as a path under the API base, for {@link wgwFetch}. */
export function toApiRelativePath(input: string): string {
  const base = wgwApiBaseUrl();
  const url = new URL(input, globalThis.location?.origin ?? "http://localhost");
  const path = url.pathname + url.search;
  return path.startsWith(base) ? path.slice(base.length) : path;
}

/** One memoized JMAP client over {@link wgwFetch}; the session is read once per page. */
export function memoizedWgwJmapClient(): { get(): JmapClient; reset(): void } {
  let cached: JmapClient | null = null;
  return {
    get: () =>
      (cached ??= new JmapClient({
        sessionUrl: "/jmap/session",
        fetch: (input, init) => wgwFetch(toApiRelativePath(input), init ?? {}),
      })),
    reset: () => {
      cached = null;
    },
  };
}

/**
 * One JMAP request on `capability`. A failure of the whole request, or a method error, throws
 * a {@link WgwRequestError} with an HTTP-like status (`methodErrorStatus` maps a method error
 * type), so callers keep classifying on `status` as they did with the REST routes.
 */
export async function wgwJmapRequest(
  client: JmapClient,
  options: {
    what: string;
    capability: string;
    using: string[];
    calls: (accountId: string) => JmapInvocation[];
    init?: { signal?: AbortSignal; headers?: Record<string, string> };
    methodErrorStatus: (type: string) => number;
  },
): Promise<Record<string, unknown>[]> {
  const { what } = options;
  try {
    if (!client.isConnected) await client.connect();
    const accountId = client.primaryAccountId(options.capability);
    const response = await client.request(options.calls(accountId), options.using, options.init);
    return response.methodResponses.map(([name, args]) => {
      if (name === "error") {
        const error = args as JmapMethodErrorArgs;
        throw new WgwRequestError(
          `${what} failed (${error.type})`,
          options.methodErrorStatus(error.type),
          error.type,
        );
      }
      return args;
    });
  } catch (error) {
    if (error instanceof JmapRequestError) {
      throw new WgwRequestError(`${what} failed (${error.status ?? 0})`, error.status ?? 0);
    }
    throw error;
  }
}
