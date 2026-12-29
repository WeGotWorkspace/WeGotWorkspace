import { ApiError, UnexpectedApiResponseError } from "@/lib/api/api-error";
import { uploadJmapPart } from "@/lib/api/wgw/drive-blob-jmap";
import {
  driveJmapSession,
  expandJmapUrl,
  toApiRelativePath,
  type DriveJmapSession,
} from "@/lib/api/wgw/drive-jmap";
import { wgwErrorMessageFromBody, wgwFetch } from "@/lib/api/wgw/http";
import {
  CORE_CAPABILITY,
  JmapMethodError,
  JmapRequestError,
  VERSIONS_CAPABILITY,
  type JmapSetError,
} from "@/lib/jmap-client";
import type {
  FileVersion,
  FileVersionCheckpointUploadRequest,
  FileVersionRecord,
  FileVersionList,
  FileVersionRestoreResult,
  VersionErrorCode,
} from "@/lib/versions/types";

/**
 * Version history over JMAP (`urn:wgw:jmap:versions`, #3225): the list is
 * `FileVersion/query` + `FileVersion/get`, content is a blob download, naming
 * and renaming are `FileVersion/set`, the server restore is
 * `FileVersion/restore` and offline checkpoints are
 * `FileVersion/importCheckpoints`. Errors keep the server's HTTP `status` and
 * `code`, so callers classify them as before.
 */

const USING = [CORE_CAPABILITY, VERSIONS_CAPABILITY];

/** One page of the history panel. */
export const FILE_VERSIONS_PAGE_SIZE = 50;

/** A failed version call, with the server's `code` (`VersionErrorCode`). */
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

/** Status of a JMAP error type that carries none of its own. */
const STATUS_OF_TYPE: Record<string, number> = {
  notFound: 404,
  accountNotFound: 404,
  invalidArguments: 400,
  invalidProperties: 422,
  forbidden: 403,
  conflict: 409,
  tooLarge: 413,
  rateLimit: 429,
  serverUnavailable: 503,
};

function fromErrorArgs(
  what: string,
  args: { type: string; description?: string; [key: string]: unknown },
): FileVersionsRequestError {
  const status = typeof args.status === "number" ? args.status : (STATUS_OF_TYPE[args.type] ?? 500);
  const code =
    typeof args.code === "string" ? args.code : args.type === "notFound" ? "not_found" : args.type;
  const headVersionId = typeof args.headVersionId === "string" ? args.headVersionId : null;
  return new FileVersionsRequestError(
    `${what} failed: ${args.description ?? args.type}`,
    status,
    code,
    headVersionId,
  );
}

/**
 * Runs a version call and turns a JMAP method error, or an HTTP failure of
 * the request, into a `FileVersionsRequestError`. A fetch that never reached
 * the server is rethrown as it is, so offline handling still sees it.
 */
async function versionCall<T>(
  what: string,
  run: (session: DriveJmapSession) => Promise<T>,
): Promise<T> {
  const session = await driveJmapSession();
  try {
    return await run(session);
  } catch (error) {
    if (error instanceof JmapMethodError) throw fromErrorArgs(what, error.args);
    if (error instanceof JmapRequestError && typeof error.status === "number") {
      throw new FileVersionsRequestError(`${what} failed: ${error.message}`, error.status);
    }
    throw error;
  }
}

function call<T>(
  session: DriveJmapSession,
  method: string,
  args: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<T> {
  return session.client.call<T>(
    method,
    { accountId: session.accountId, ...args },
    { using: USING, ...(signal ? { signal } : {}) },
  );
}

/** Blob ids of the versions this tab has listed, so reading content takes one request. */
const blobIds = new Map<string, string>();

function remember<T extends FileVersion>(records: T[]): T[] {
  return records.map((record) => {
    if (typeof record.blobId === "string") blobIds.set(record.versionId, record.blobId);
    return record;
  });
}

/** `maxObjectsInGet` of the JMAP session: ids one `get` call may carry. */
const MAX_OBJECTS_IN_GET = 500;

function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

function setFailure(what: string, error: JmapSetError | undefined): FileVersionsRequestError {
  return fromErrorArgs(what, error ?? { type: "serverFail" });
}

/**
 * One page of history, open head first, then newest `effectiveTime` first.
 * `before` is the position of the page (as the opaque cursor string the
 * history hook passes back); `nextBefore` is null on the last page.
 */
export async function fetchFileVersions(
  nodeId: string,
  options: { before?: string | null; limit?: number; signal?: AbortSignal } = {},
): Promise<FileVersionList> {
  const position = Math.max(0, Number.parseInt(options.before ?? "0", 10) || 0);
  const limit = options.limit ?? FILE_VERSIONS_PAGE_SIZE;
  return versionCall("FileVersion/query", async (session) => {
    const queryCall = [
      "FileVersion/query",
      { accountId: session.accountId, filter: { nodeId }, position, limit },
      "q",
    ] as const;
    // The get chains off the query while one call can carry its ids; a longer
    // page (a push reload of a long history) is fetched in chunks after it.
    const chained = limit <= MAX_OBJECTS_IN_GET;
    const response = await session.client.request(
      chained
        ? [
            [...queryCall],
            [
              "FileVersion/get",
              {
                accountId: session.accountId,
                "#ids": { resultOf: "q", name: "FileVersion/query", path: "/ids" },
              },
              "g",
            ],
          ]
        : [[...queryCall]],
      USING,
      options.signal ? { signal: options.signal } : undefined,
    );
    const [queryName, queryArgs] = response.methodResponses[0] ?? [];
    if (queryName === "error") {
      throw new JmapMethodError("FileVersion/query", "q", queryArgs as { type: string });
    }
    const query = queryArgs as { ids?: unknown; total?: unknown } | undefined;
    if (!Array.isArray(query?.ids)) {
      throw new UnexpectedApiResponseError("FileVersion/query returned no versions");
    }
    const records: FileVersionRecord[] = [];
    const gets = chained
      ? [response.methodResponses[1]]
      : (
          await Promise.all(
            chunk(query.ids as string[], MAX_OBJECTS_IN_GET).map(async (ids, i) => {
              const got = await session.client.request(
                [["FileVersion/get", { accountId: session.accountId, ids }, `g${i}`]],
                USING,
                options.signal ? { signal: options.signal } : undefined,
              );
              return got.methodResponses[0];
            }),
          )
        ).map((r) => r);
    for (const [getName, getArgs] of gets.map((r) => r ?? [])) {
      if (getName === "error") {
        throw new JmapMethodError("FileVersion/get", "g", getArgs as { type: string });
      }
      const list = (getArgs as { list?: unknown } | undefined)?.list;
      if (!Array.isArray(list)) {
        throw new UnexpectedApiResponseError("FileVersion/query returned no versions");
      }
      records.push(...(list as FileVersionRecord[]));
    }
    // The order is the query's; get answers in the order of its ids, minus any it could not find.
    const byId = new Map(records.map((record) => [record.versionId, record]));
    const versions = remember(
      (query.ids as string[]).flatMap((id) => {
        const record = byId.get(id);
        return record ? [record] : [];
      }),
    );
    const next = position + query.ids.length;
    const total = typeof query.total === "number" ? query.total : next;
    return { versions, nextBefore: query.ids.length > 0 && next < total ? String(next) : null };
  });
}

async function blobIdOf(
  session: DriveJmapSession,
  versionId: string,
  signal?: AbortSignal,
  fresh = false,
): Promise<string> {
  const known = fresh ? undefined : blobIds.get(versionId);
  if (known) return known;
  const got = await call<{ list?: FileVersionRecord[] }>(
    session,
    "FileVersion/get",
    { ids: [versionId], properties: ["versionId", "blobId"] },
    signal,
  );
  const blobId = got.list?.[0]?.blobId;
  if (typeof blobId !== "string") {
    throw new FileVersionsRequestError("FileVersion/get failed: notFound", 404, "not_found");
  }
  blobIds.set(versionId, blobId);
  return blobId;
}

/**
 * The full text of a version, from its blob. By default it is decoded without
 * dropping a byte order mark, so its sha256 is the server's; `keepBom: false`
 * drops one, as a Markdown editor reads its document.
 */
export async function fetchFileVersionContent(
  versionId: string,
  signal?: AbortSignal,
  options: { keepBom?: boolean } = {},
): Promise<string> {
  return versionCall("FileVersion content", async (session) => {
    // An open head keeps its version id while its blob id moves with the text:
    // a 404 on a remembered blob id asks `FileVersion/get` once more.
    for (let attempt = 0; ; attempt++) {
      const remembered = blobIds.has(versionId);
      const blobId = await blobIdOf(session, versionId, signal, attempt > 0);
      const url = expandJmapUrl(session.downloadUrl, {
        accountId: session.accountId,
        blobId,
        name: "version.txt",
        type: "text/plain",
      });
      const res = await wgwFetch(toApiRelativePath(url), signal ? { signal } : {});
      if (res.ok) {
        return new TextDecoder("utf-8", { ignoreBOM: options.keepBom ?? true }).decode(
          await res.arrayBuffer(),
        );
      }
      blobIds.delete(versionId);
      if (res.status === 404 && remembered && attempt === 0) continue;
      // A blob the caller may not read, or a version that no longer rebuilds, is a 404.
      throw new FileVersionsRequestError(
        `FileVersion content failed: ${wgwErrorMessageFromBody(await res.text(), res.status, res.statusText)}`,
        res.status,
        res.status === 404 ? "not_found" : undefined,
      );
    }
  });
}

/** `FileVersion/importCheckpoints`: the stored version id of each checkpoint, in order. */
export async function uploadFileVersionCheckpoints(
  body: FileVersionCheckpointUploadRequest,
): Promise<string[]> {
  return versionCall("FileVersion/importCheckpoints", async (session) => {
    const parsed = await call<{ versionIds?: unknown }>(
      session,
      "FileVersion/importCheckpoints",
      body as unknown as Record<string, unknown>,
    );
    const ids = parsed.versionIds;
    if (!Array.isArray(ids) || ids.length !== body.checkpoints.length) {
      throw new UnexpectedApiResponseError("FileVersion/importCheckpoints returned no versionIds");
    }
    return ids as string[];
  });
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

type SetResult = {
  created?: Record<string, FileVersionRecord> | null;
  updated?: Record<string, FileVersionRecord | null> | null;
  notCreated?: Record<string, JmapSetError> | null;
  notUpdated?: Record<string, JmapSetError> | null;
};

/** `FileVersion/set` create: seals the head under this name ("Name version" on Current). */
export async function createNamedFileVersion(nodeId: string, name: string): Promise<FileVersion> {
  return versionCall("FileVersion/set", async (session) => {
    const result = await call<SetResult>(session, "FileVersion/set", {
      create: { named: { nodeId, name } },
    });
    const created = result.created?.named;
    if (!created) throw setFailure("FileVersion/set", result.notCreated?.named);
    if (!created.versionId)
      throw new UnexpectedApiResponseError("FileVersion/set returned no version");
    return remember([created])[0]!;
  });
}

/** `FileVersion/set` update: renames a version, or clears its name with null. */
export async function renameFileVersion(
  versionId: string,
  name: string | null,
): Promise<FileVersion> {
  return versionCall("FileVersion/set", async (session) => {
    const response = await session.client.request(
      [
        [
          "FileVersion/set",
          { accountId: session.accountId, update: { [versionId]: { name } } },
          "s",
        ],
        ["FileVersion/get", { accountId: session.accountId, ids: [versionId] }, "g"],
      ],
      USING,
    );
    const [setName, setArgs] = response.methodResponses[0] ?? [];
    if (setName === "error")
      throw new JmapMethodError("FileVersion/set", "s", setArgs as { type: string });
    const result = setArgs as SetResult;
    if (!result.updated || !(versionId in result.updated)) {
      throw setFailure("FileVersion/set", result.notUpdated?.[versionId]);
    }
    const [, getArgs] = response.methodResponses[1] ?? [];
    const record = (getArgs as { list?: FileVersionRecord[] } | undefined)?.list?.[0];
    if (!record?.versionId)
      throw new UnexpectedApiResponseError("FileVersion/set returned no version");
    return remember([record])[0]!;
  });
}

/** `FileVersion/restore`: the server restore, used when no editor is open. */
export async function restoreFileVersionOnServer(
  versionId: string,
): Promise<FileVersionRestoreResult> {
  return versionCall("FileVersion/restore", async (session) => {
    const result = await call<Partial<FileVersionRestoreResult>>(session, "FileVersion/restore", {
      id: versionId,
    });
    if (!result.restored) {
      throw new UnexpectedApiResponseError("FileVersion/restore returned no version");
    }
    return {
      restored: remember([result.restored])[0]!,
      beforeRestoreVersionId: result.beforeRestoreVersionId ?? null,
    };
  });
}

/** Forgets listed blob ids, for tests. */
export function resetFileVersionBlobIdsForTests(): void {
  blobIds.clear();
}

export type { FileVersion };
