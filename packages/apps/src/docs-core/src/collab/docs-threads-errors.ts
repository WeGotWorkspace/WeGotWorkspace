import { WgwRequestError } from "@/lib/api/wgw/request-error";
import type { ThreadsErrorFactory } from "@/lib/api/wgw/threads-jmap";

/** A failed Docs threads request (`ThreadEntry` over JMAP), with the status and API code REST had. */
export class DocsThreadsRequestError extends WgwRequestError {}

export const docsThreadsError: ThreadsErrorFactory = (message, status, code, detail) =>
  new DocsThreadsRequestError(message, status, code, detail);

/**
 * The server cannot give the changes since the `since` state (expired, from before a reset, or
 * too many to walk): the feed starts over with a full read.
 */
export function isDocsThreadsCannotCalculateChanges(error: unknown): boolean {
  return (
    error instanceof DocsThreadsRequestError &&
    (error.code === "cannotCalculateChanges" || error.code === "tooManyChanges")
  );
}
