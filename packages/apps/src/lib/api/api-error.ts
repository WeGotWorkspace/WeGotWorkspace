/**
 * An API request that failed with an HTTP status, so callers classify on
 * `status` and `code`, never on the message text. New HTTP failures use it; a
 * few older classes still extend `Error` with their own `status` (listed in
 * `.agents/skills/client-transport/SKILL.md`).
 *
 * `code` is the server's machine code from the `{ error, code? }` body when the
 * client parsed it (`.agents/skills/api/rest-design.md#errors`).
 *
 * The base sets no `name`: subclasses keep the name they had, so `String(error)`
 * and every message a user can see stay the same.
 */
export class ApiError extends Error {
  readonly status: number;
  readonly code: string | undefined;
  /** The server's own words for the refusal, for a message shown to the person. */
  readonly detail: string | undefined;

  constructor(message: string, status: number, code?: string, detail?: string) {
    super(message);
    this.status = status;
    this.code = code;
    this.detail = detail;
  }
}

export function isApiError(error: unknown): error is ApiError {
  return error instanceof ApiError;
}

/**
 * The server answered, but the client cannot use the answer: a body that is
 * not JSON, a response without a field the contract promises (an id, a
 * `blobId`, a new state, a token), or a record that cannot be read back right
 * after it was written. There is no HTTP status to classify on, so it carries
 * none: the offline outbox keeps treating it as transient, as it did when this
 * was a bare `Error`.
 *
 * Like `ApiError`, it sets no `name`, so `String(error)` and the message stay
 * the same as before.
 */
export class UnexpectedApiResponseError extends Error {}

/** Statuses a proxy or host sends when the server behind it is down or does not answer. */
const SERVER_OUTAGE_STATUSES: ReadonlySet<number> = new Set([502, 503, 504]);

/**
 * True for a 502, 503 or 504 that did not come from the app. The app answers its
 * own 503s (a busy lock, a missing key) with a JSON body and a machine `code`; a
 * proxy, a host error page or PHP that is down answers with HTML or nothing.
 */
export function isServerOutageResponse(res: Response): boolean {
  if (!SERVER_OUTAGE_STATUSES.has(res.status)) return false;
  const contentType = res.headers.get("content-type")?.toLowerCase() ?? "";
  return !contentType.includes("json");
}

/**
 * The host answered for a server that is down (see {@link isServerOutageResponse}).
 * Offline code treats it like a request that never reached the server: reads fall
 * back to the device copy and writes wait in the outbox (#3194).
 */
export class ServerUnavailableError extends ApiError {
  constructor(status: number) {
    super(`The server is not available right now (${status})`, status);
  }
}
