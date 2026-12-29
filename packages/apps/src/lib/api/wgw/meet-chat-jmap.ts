import { ApiError, UnexpectedApiResponseError } from "@/lib/api/api-error";
import { wgwApiBaseUrl, wgwFetch } from "@/lib/api/wgw/http";
import {
  CHAT_CAPABILITY,
  CORE_CAPABILITY,
  JmapClient,
  JmapMethodError,
  type JmapSetError,
  type SetResponse,
} from "@/lib/jmap-client";

function toApiRelativePath(input: string): string {
  const base = wgwApiBaseUrl();
  const url = new URL(input, window.location.origin);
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

let writeClient: Promise<{ client: JmapClient; accountId: string }> | null = null;

/** One connected client for chat writes per page: its session is fetched once. */
function chatWriteClient(): Promise<{ client: JmapClient; accountId: string }> {
  writeClient ??= (async () => {
    const client = createMeetChatJmapClient();
    await client.connect();
    return { client, accountId: client.primaryAccountId(CHAT_CAPABILITY) };
  })().catch((error: unknown) => {
    writeClient = null;
    throw error;
  });
  return writeClient;
}

/** Test-only: forget the connected write client (and its session). */
export function resetMeetChatJmapWriteClientForTests(): void {
  writeClient = null;
}

async function chatSet<T>(
  type: ChatSetType,
  args: Record<string, unknown>,
  opts?: ChatSetOpts,
): Promise<SetResponse<T>> {
  const { client, accountId } = await chatWriteClient();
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
