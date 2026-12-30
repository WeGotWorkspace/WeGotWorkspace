import { ApiError } from "@/lib/api/api-error";

/** The path walked off the server. Status 404 so a queued mutation is not retried. */
export class FileNodeNotFoundError extends Error {
  readonly status = 404;

  constructor(path: string) {
    super(`FileNode not found: ${path}`);
    this.name = "FileNodeNotFoundError";
  }
}

/**
 * Home was absent after a successful top-level query.
 * No HTTP status: an empty index is usually a session glitch, and the outbox must keep retrying.
 * A missing group root does not reach this error; it falls through to UnsupportedDrivePathError (404).
 */
export class FileNodeRootUnavailableError extends Error {
  constructor(prefix: string) {
    super(`FileNode root unavailable: ${prefix}`);
    this.name = "FileNodeRootUnavailableError";
  }
}

/**
 * Path is outside home, group roots, and shared roots.
 * `status = 404` is a classification choice, not a server response. Retrying an
 * unsupported path does not help, so the queued mutation stays permanent.
 * Narrow window: `loadSharedRoots` can succeed and still omit a share the server
 * temporarily left out, which would make a valid mutation permanent.
 * `fetchDriveSharedWithMe` throws on a real HTTP failure, so that window is narrow.
 */
export class UnsupportedDrivePathError extends Error {
  readonly status = 404;

  constructor(path: string) {
    super(`Unsupported drive path: ${path}`);
    this.name = "UnsupportedDrivePathError";
  }
}

/** HTTP failure from Drive context or an RFC 8620 blob endpoint. */
export class DriveTransportError extends ApiError {
  constructor(message: string, status: number) {
    super(message, status);
    this.name = "DriveTransportError";
  }
}
