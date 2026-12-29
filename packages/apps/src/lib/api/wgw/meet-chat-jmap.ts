import { ApiError, UnexpectedApiResponseError } from "@/lib/api/api-error";
import { wgwApiBaseUrl, wgwFetch } from "@/lib/api/wgw/http";
import {
  CHAT_CAPABILITY,
  CORE_CAPABILITY,
  JmapClient,
  JmapMethodError,
  type GetResponse,
  type JmapSetError,
  type SetResponse,
} from "@/lib/jmap-client";
import { getInChunks, maxObjectsInGet } from "@/lib/jmap-client/core/get-chunks";

function toApiRelativePath(input: string): string {
  const base = wgwApiBaseUrl();
  const url = new URL(input, globalThis.location?.origin ?? "http://localhost");
  const path = url.pathname + url.search;
  return path.startsWith(base) ? path.slice(base.length) : path;
}

/** Fresh inbound client — JmapClient tracks per-type sync states. */
export function createMeetChatJmapClient(): JmapClient {
  return new JmapClient({
    sessionUrl: "/jmap/session",
    fetch: (input, init) => wgwFetch(toApiRelativePath(input), init ?? {}),
  });
}

/**
 * A chat request the server refused. For a REST read, `status` and `code` are
 * the HTTP answer. For a write (`ChatMessage/set`, `ChatChannel/set`), `status`
 * is the HTTP status the REST route answered for the same refusal, so the
 * outbox and the callers classify it as before (404 gone, 403 no access, 429
 * budget spent), and `code` is the SetError type.
 */
export class MeetChatRequestError extends ApiError {}

const SET_ERROR_STATUS: Record<string, number> = {
  notFound: 404,
  forbidden: 403,
  invalidProperties: 400,
  invalidPatch: 400,
  stateMismatch: 409,
  tooLarge: 413,
  rateLimit: 429,
  overQuota: 507,
  serverFail: 500,
};

function setErrorToApiError(type: string, setError: JmapSetError): MeetChatRequestError {
  return new MeetChatRequestError(
    `${type}/set failed: ${setError.type}`,
    SET_ERROR_STATUS[setError.type] ?? 400,
    setError.type,
    typeof setError.description === "string" ? setError.description : undefined,
  );
}

type ChatSetType = "ChatChannel" | "ChatMessage";

type ChatSetOpts = { signal?: AbortSignal };

const CHAT_USING = [CORE_CAPABILITY, CHAT_CAPABILITY];

export type MeetChatJmap = { client: JmapClient; accountId: string };

let sharedClient: Promise<MeetChatJmap> | null = null;

/**
 * The page's one connected chat client, for reads, writes and the live round: its
 * session is fetched once, and the sync states the reads keep are the ones the push
 * compares (see `meet-chat-jmap-pull.ts`).
 */
export function meetChatJmap(): Promise<MeetChatJmap> {
  sharedClient ??= (async () => {
    const client = createMeetChatJmapClient();
    await client.connect();
    return { client, accountId: client.primaryAccountId(CHAT_CAPABILITY) };
  })().catch((error: unknown) => {
    sharedClient = null;
    throw error;
  });
  return sharedClient;
}

/** Test-only: forget the connected client (and its session). */
export function resetMeetChatJmapForTests(): void {
  sharedClient = null;
}

/** A refused chat read as the REST read answered it: `notFound` is 404, so `isMeetChatGone` holds. */
export function chatReadError(name: string, error: JmapMethodError): MeetChatRequestError {
  return new MeetChatRequestError(
    `${name} failed: ${error.errorType}`,
    SET_ERROR_STATUS[error.errorType] ?? (error.errorType === "cannotCalculateChanges" ? 409 : 400),
    error.errorType,
    typeof error.args.description === "string" ? error.args.description : undefined,
  );
}

/** Channels by id, or every channel the user can read (`ids` null). */
export async function chatGetChannels<T>(
  ids: readonly string[] | null,
  opts?: ChatSetOpts,
): Promise<{ list: T[]; notFound: string[] }> {
  const { client, accountId } = await meetChatJmap();
  try {
    const response = await client.call<{ list: T[]; notFound?: string[] | null }>(
      "ChatChannel/get",
      { accountId, ids: ids === null ? null : [...ids] },
      { using: CHAT_USING, ...(opts?.signal ? { signal: opts.signal } : {}) },
    );
    return { list: response.list, notFound: response.notFound ?? [] };
  } catch (error) {
    if (error instanceof JmapMethodError) throw chatReadError("ChatChannel/get", error);
    throw error;
  }
}

async function chatSet<T>(
  type: ChatSetType,
  args: Record<string, unknown>,
  opts?: ChatSetOpts,
): Promise<SetResponse<T>> {
  const { client, accountId } = await meetChatJmap();
  try {
    return await client.call<SetResponse<T>>(
      `${type}/set`,
      { accountId, ...args },
      { using: CHAT_USING, ...(opts?.signal ? { signal: opts.signal } : {}) },
    );
  } catch (error) {
    if (error instanceof JmapMethodError) {
      throw setErrorToApiError(type, {
        type: error.errorType,
        description: error.args.description,
      });
    }
    throw error;
  }
}

/** Creates one object; answers what the server stored (the whole object). */
export async function chatSetCreate<T>(
  type: ChatSetType,
  create: Record<string, unknown>,
  opts?: ChatSetOpts,
): Promise<T> {
  const key = "c0";
  const response = await chatSet<T>(type, { create: { [key]: create } }, opts);
  const setError = response.notCreated?.[key];
  if (setError) throw setErrorToApiError(type, setError);
  const created = response.created?.[key];
  if (!created) throw new UnexpectedApiResponseError(`${type}/set created nothing`);
  return created as T;
}

/** Updates one object; answers the whole object as the server now has it. */
export async function chatSetUpdate<T>(
  type: ChatSetType,
  id: string,
  patch: Record<string, unknown>,
  opts?: ChatSetOpts,
): Promise<T> {
  const response = await chatSet<T>(type, { update: { [id]: patch } }, opts);
  const setError = response.notUpdated?.[id];
  if (setError) throw setErrorToApiError(type, setError);
  const updated = response.updated?.[id];
  if (!updated) throw new UnexpectedApiResponseError(`${type}/set updated nothing`);
  return updated as T;
}

export async function chatSetDestroy(
  type: ChatSetType,
  id: string,
  opts?: ChatSetOpts,
): Promise<void> {
  const response = await chatSet<unknown>(type, { destroy: [id] }, opts);
  const setError = response.notDestroyed?.[id];
  if (setError) throw setErrorToApiError(type, setError);
}

/**
 * Every channel and every message the caller can read, in one request:
 * `ChatChannel/get`, `ChatMessage/query` and `ChatMessage/get` by result reference.
 * More messages than one get may carry are fetched again in chunks. For an account
 * that keeps no device copy (#2840), which reads everything on every load.
 */
export async function chatReadAll<C, M>(): Promise<{ channels: C[]; messages: M[] }> {
  const { client, accountId } = await meetChatJmap();
  const [channelsCall, queryCall, messagesCall] = [
    client.nextCallId(),
    client.nextCallId(),
    client.nextCallId(),
  ];
  const response = await client.request(
    [
      ["ChatChannel/get", { accountId, ids: null }, channelsCall],
      ["ChatMessage/query", { accountId }, queryCall],
      [
        "ChatMessage/get",
        { accountId, "#ids": { resultOf: queryCall, name: "ChatMessage/query", path: "/ids" } },
        messagesCall,
      ],
    ],
    CHAT_USING,
  );
  const answer = (callId: string, name: string) => {
    const invocation = response.methodResponses.find(([, , id]) => id === callId);
    if (!invocation || invocation[0] === "error") {
      throw chatReadError(
        name,
        new JmapMethodError(name, callId, (invocation?.[1] ?? { type: "serverFail" }) as never),
      );
    }
    return invocation[1] as Record<string, unknown>;
  };
  const channels = answer(channelsCall, "ChatChannel/get").list as C[];
  const ids = answer(queryCall, "ChatMessage/query").ids as string[];
  const got = response.methodResponses.find(([, , id]) => id === messagesCall);
  if (got && got[0] !== "error") return { channels, messages: (got[1] as { list: M[] }).list };
  // Above the server's `maxObjectsInGet`: the same ids in chunks.
  const chunked = await getInChunks(ids, maxObjectsInGet(client.session), (pageIds) =>
    client.call<GetResponse<M>>("ChatMessage/get", { accountId, ids: pageIds }, CHAT_USING),
  );
  return { channels, messages: chunked.list };
}
