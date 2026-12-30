import { createWgwJmapClient } from "@/lib/api/wgw/wgw-jmap-client";
import type { JmapClient, JmapSetError } from "@/lib/jmap-client";
import type { JmapThreadsClient } from "@/lib/jmap-client/threads/JmapThreadsClient";
import { threadFailure, threadSetErrorStatus } from "@/lib/jmap-client/threads/thread-errors";

/** Builds the domain error a thread caller classifies on (status and API code). */
export type ThreadsErrorFactory = (
  message: string,
  status: number,
  code?: string,
  detail?: string,
) => Error;

let cachedClient: JmapClient | null = null;

/** The comment threads JMAP client (#3224), on the tab's shared session and reads. */
export function threadsJmapClient(): JmapClient {
  cachedClient ??= createWgwJmapClient();
  return cachedClient;
}

/** Test-only: drop the memoized client (and its session). */
export function resetThreadsJmapClientForTests(): void {
  cachedClient = null;
}

/** A JMAP thread failure as the caller's error; one without a status passes on as it is. */
export function asThreadsError(error: unknown, toError: ThreadsErrorFactory): unknown {
  const failure = threadFailure(error);
  return failure ? toError(failure.message, failure.status, failure.code, failure.detail) : error;
}

/** A refused `ThreadEntry/set` item as the caller's error. */
export function threadSetError(
  where: string,
  error: JmapSetError,
  toError: ThreadsErrorFactory,
): Error {
  const { status, code } = threadSetErrorStatus(error);
  return toError(`${where} failed (${error.type})`, status, code, error.description);
}

/** Runs one thread exchange; failures leave as `toError` errors with the REST status and code. */
export async function withThreads<T>(
  toError: ThreadsErrorFactory,
  run: (threads: JmapThreadsClient) => Promise<T>,
): Promise<T> {
  const client = threadsJmapClient();
  try {
    // Loaded on the first thread exchange, so an app's route chunk does not carry it.
    const [{ JmapThreadsClient: Threads }] = await Promise.all([
      import("@/lib/jmap-client/threads/JmapThreadsClient"),
      client.isConnected ? undefined : client.connect(),
    ]);
    return await run(new Threads(client));
  } catch (error) {
    throw asThreadsError(error, toError);
  }
}
