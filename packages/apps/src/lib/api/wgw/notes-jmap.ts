import { ApiError } from "@/lib/api/api-error";
import { apiErrorText } from "@/lib/api/wgw/error-text";
import { wgwApiBaseUrl, wgwFetch } from "@/lib/api/wgw/http";
import { JmapClient, JmapMethodError, JmapNotesClient, JmapRequestError } from "@/lib/jmap-client";
import type { JmapSetError } from "@/lib/jmap-client";
import { NOTES_CAPABILITY } from "@/lib/jmap-client/core/types";

/**
 * A failed Notes request. `status` and `code` keep the meaning they had on the
 * REST routes (404 `not_found`, 409 `notebookHasContents`, 412 for a stale
 * etag, …), so the offline outbox and the dialogs classify JMAP failures as
 * before. `code` is the API error code or the JMAP error type.
 */
export class NotesVjournalRequestError extends ApiError {}

function toApiRelativePath(input: string): string {
  const base = wgwApiBaseUrl();
  const url = new URL(input, globalThis.location?.origin ?? "http://localhost");
  const path = url.pathname + url.search;
  return path.startsWith(base) ? path.slice(base.length) : path;
}

let cachedClient: JmapClient | null = null;

/** Fresh inbound client — JmapClient tracks per-type sync states. */
export function createNotesJmapClient(): JmapClient {
  return new JmapClient({
    sessionUrl: "/jmap/session",
    fetch: (input, init) => wgwFetch(toApiRelativePath(input), init ?? {}),
  });
}

/** Shared client for writes, reads and collection pickers (session cached per page). */
export function notesJmapClient(): JmapClient {
  if (!cachedClient) cachedClient = createNotesJmapClient();
  return cachedClient;
}

/** Test-only: drop the memoized client (and its session). */
export function resetNotesJmapClientForTests(): void {
  cachedClient = null;
}

/**
 * A JMAP failure as a `NotesVjournalRequestError`. A fetch that never reached
 * the server (offline) is passed on as it is, so the offline queue still sees it.
 */
export function asNotesError(error: unknown): unknown {
  if (error instanceof NotesVjournalRequestError) return error;
  if (error instanceof JmapRequestError) {
    const body = (error.detail ?? {}) as { code?: unknown };
    const code = typeof body.code === "string" ? body.code : error.problemType;
    return new NotesVjournalRequestError(
      error.message,
      error.status ?? 502,
      code,
      apiErrorText(error.detail) ?? undefined,
    );
  }
  if (error instanceof JmapMethodError) {
    const status =
      error.errorType === "forbidden"
        ? 403
        : error.errorType === "serverFail"
          ? 500
          : error.errorType === "stateMismatch"
            ? 412
            : 400;
    return new NotesVjournalRequestError(
      error.message,
      status,
      error.errorType,
      error.args.description,
    );
  }
  return error;
}

/** The REST status and code a Note/set or Notebook/set refusal stands for. */
export function notesSetErrorStatus(error: JmapSetError): { status: number; code: string } {
  switch (error.type) {
    case "wgw:etagMismatch":
      return { status: 412, code: "precondition_failed" };
    case "stateMismatch":
      return { status: 412, code: "stateMismatch" };
    case "notFound":
      return { status: 404, code: "not_found" };
    case "forbidden":
      return { status: 403, code: "forbidden" };
    case "wgw:noteArchived":
      return { status: 409, code: "note_archived" };
    case "alreadyExists":
      return { status: 409, code: "alreadyExists" };
    case "notebookHasContents":
      return { status: 409, code: "notebookHasContents" };
    case "tooLarge":
      return { status: 413, code: "tooLarge" };
    case "serverFail":
      return { status: 500, code: "serverFail" };
    default:
      return { status: 400, code: error.type };
  }
}

export function setErrorToNotesError(
  where: string,
  error: JmapSetError,
): NotesVjournalRequestError {
  const { status, code } = notesSetErrorStatus(error);
  return new NotesVjournalRequestError(
    `${where} failed (${error.type})`,
    status,
    code,
    error.description,
  );
}

/** The connected Notes client and the account its methods act on. */
export type ConnectedNotes = { notes: JmapNotesClient; accountId: string };

/** Runs one JMAP exchange on the shared client; its failures come out as `NotesVjournalRequestError`. */
export async function withNotes<T>(run: (connected: ConnectedNotes) => Promise<T>): Promise<T> {
  const client = notesJmapClient();
  try {
    if (!client.isConnected) await client.connect();
    return await run({
      notes: new JmapNotesClient(client),
      accountId: client.primaryAccountId(NOTES_CAPABILITY),
    });
  } catch (error) {
    throw asNotesError(error);
  }
}
