import { ApiError, UnexpectedApiResponseError } from "@/lib/api/api-error";
import { uploadJmapPart } from "@/lib/api/wgw/drive-blob-jmap";
import { driveJmapSession } from "@/lib/api/wgw/drive-jmap";
import { wgwErrorMessageFromBody, wgwFetch, wgwReadJson } from "@/lib/api/wgw/http";
import type {
  FileVersion,
  FileVersionCheckpointUploadRequest,
  FileVersionCheckpointUploadResponse,
  FileVersionList,
  FileVersionListResponse,
  VersionErrorCode,
} from "@/lib/versions/types";

/**
 * Version history routes (Epic #2399, spec § API) that the offline chunk and
 * the history data hook use: list, content, and the checkpoint upload.
 */

/** A failed version route, with the server's `code` (`VersionErrorCode`). */
export class FileVersionsRequestError extends ApiError {
  /** `headVersionId` of a 409 `base_missing` / `base_changed`. */
  readonly headVersionId: string | null;

  constructor(message: string, status: number, code?: string, headVersionId: string | null = null) {
    super(message, status, code);
    this.headVersionId = headVersionId;
  }
}

export function isVersionErrorCode(error: unknown, code: VersionErrorCode): boolean {
  return error instanceof FileVersionsRequestError && error.code === code;
}

async function failure(res: Response, what: string): Promise<FileVersionsRequestError> {
  const text = await res.text();
  let code: string | undefined;
  let headVersionId: string | null = null;
  try {
    const body = JSON.parse(text) as { code?: unknown; headVersionId?: unknown };
    if (typeof body.code === "string") code = body.code;
    if (typeof body.headVersionId === "string") headVersionId = body.headVersionId;
  } catch {
    // Not JSON: no code.
  }
  return new FileVersionsRequestError(
    `${what} failed: ${wgwErrorMessageFromBody(text, res.status, res.statusText)}`,
    res.status,
    code,
    headVersionId,
  );
}

/** One page of `GET files/versions`, newest `effectiveTime` first. */
export async function fetchFileVersions(
  nodeId: string,
  options: { before?: string | null; limit?: number; signal?: AbortSignal } = {},
): Promise<FileVersionList> {
  const query = new URLSearchParams({ nodeId });
  if (options.before) query.set("before", options.before);
  if (options.limit) query.set("limit", String(options.limit));
  const res = await wgwFetch(`/files/versions?${query.toString()}`, { signal: options.signal });
  if (!res.ok) throw await failure(res, "GET /files/versions");
  const body = (await wgwReadJson(res)) as Partial<FileVersionListResponse>;
  if (!body.data || !Array.isArray(body.data.versions)) {
    throw new UnexpectedApiResponseError("GET /files/versions returned no versions");
  }
  return body.data;
}

/**
 * The full text of a version. Decoded without dropping a byte order mark, so
 * its sha256 is the server's.
 */
export async function fetchFileVersionContent(
  versionId: string,
  signal?: AbortSignal,
): Promise<string> {
  const res = await wgwFetch(`/files/versions/${encodeURIComponent(versionId)}/content`, {
    signal,
  });
  if (!res.ok) throw await failure(res, "GET /files/versions/{id}/content");
  return new TextDecoder("utf-8", { ignoreBOM: true }).decode(await res.arrayBuffer());
}

/** `POST files/versions/checkpoints`: the stored version id of each checkpoint, in order. */
export async function uploadFileVersionCheckpoints(
  body: FileVersionCheckpointUploadRequest,
): Promise<string[]> {
  const res = await wgwFetch("/files/versions/checkpoints", {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw await failure(res, "POST /files/versions/checkpoints");
  const parsed = (await wgwReadJson(res)) as Partial<FileVersionCheckpointUploadResponse>;
  const ids = parsed.data?.versionIds;
  if (!Array.isArray(ids) || ids.length !== body.checkpoints.length) {
    throw new UnexpectedApiResponseError("POST /files/versions/checkpoints returned no versionIds");
  }
  return ids;
}

/** Uploads a large checkpoint's full text through `jmap/upload`; the server reads the blob. */
export async function uploadFileVersionCheckpointBlob(text: string): Promise<string> {
  const session = await driveJmapSession();
  const { blobId } = await uploadJmapPart(
    session,
    new Blob([text], { type: "text/plain; charset=utf-8" }),
    { mediaType: "text/plain" },
  );
  return blobId;
}

export type { FileVersion };
