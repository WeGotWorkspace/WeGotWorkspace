import { JmapMethodError, JmapRequestError, JmapSetItemError } from "../core/errors.js";
import type { JmapSetError } from "../core/types.js";

/** A thread failure as the removed REST routes answered it: HTTP status and API `code`. */
export type ThreadFailureStatus = { status: number; code: string };

/** Properties whose refusal the REST routes answered with 422, not 400. */
const UNPROCESSABLE_PROPERTIES = new Set(["toggleReaction", "parentId"]);

/**
 * A `ThreadEntry/set` SetError (#3224) as the status and code the REST thread routes answered,
 * so the panel, the Docs comment hooks and the offline queue keep classifying on them.
 */
export function threadSetErrorStatus(error: JmapSetError): ThreadFailureStatus {
  switch (error.type) {
    case "wgw:subjectMoved":
      return { status: 409, code: "subject_moved" };
    case "wgw:alreadyStored":
      return { status: 409, code: "already_stored" };
    case "wgw:threadFull":
      return { status: 409, code: "thread_full" };
    case "wgw:conflict":
      return { status: 409, code: "conflict" };
    case "notFound":
      return { status: 404, code: "not_found" };
    case "forbidden":
      return { status: 403, code: "forbidden" };
    case "tooLarge":
      return { status: 413, code: "payload_too_large" };
    case "invalidProperties":
      return (error.properties ?? []).some((property) => UNPROCESSABLE_PROPERTIES.has(property))
        ? { status: 422, code: "invalidProperties" }
        : { status: 400, code: "invalidProperties" };
    case "serverFail":
      return { status: 500, code: "serverFail" };
    default:
      return { status: 400, code: error.type };
  }
}

/**
 * A `ThreadEntry` method error as a status. `forbidden` on a read is a subject the caller cannot
 * see, which REST answered 404. `cannotCalculateChanges` and `tooManyChanges` keep their names
 * as the code, so a feed starts over with a full read.
 */
export function threadMethodErrorStatus(type: string): ThreadFailureStatus {
  switch (type) {
    case "forbidden":
      return { status: 404, code: "not_found" };
    case "serverFail":
      return { status: 500, code: "serverFail" };
    default:
      return { status: 400, code: type };
  }
}

/** A failed thread request with its status; null for a failure without one (offline). */
export type ThreadFailure = ThreadFailureStatus & { message: string; detail?: string };

/**
 * The status and code of a JMAP thread failure, or null when the request never got an answer
 * (a network error, or the server outage `wgwFetch` already reported): that one passes on as
 * it is, so callers still see it as offline.
 */
export function threadFailure(error: unknown): ThreadFailure | null {
  if (error instanceof JmapSetItemError) {
    return {
      ...threadSetErrorStatus(error.setError),
      message: error.message,
      detail: error.setError.description,
    };
  }
  if (error instanceof JmapMethodError) {
    return {
      ...threadMethodErrorStatus(error.errorType),
      message: error.message,
      detail: error.args.description,
    };
  }
  if (error instanceof JmapRequestError) {
    const body = (error.detail ?? {}) as { code?: unknown };
    const code = typeof body.code === "string" ? body.code : (error.problemType ?? "request");
    return { status: error.status ?? 502, code, message: error.message };
  }
  return null;
}
