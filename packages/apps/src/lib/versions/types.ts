/**
 * Version history contract shared by the client chunks of Epic #2399
 * (.agents/specs/2399-version-history/spec.md).
 *
 * Wire types come from the OpenAPI contract (`pnpm check:api-types` keeps the
 * generated module in sync); this file adds the client-side names the spec
 * fixes: headers, error codes, limits and the Yjs names of a restore.
 */
import type {
  FileVersion as FileVersionRecord,
  FileVersionRestoreResult as FileVersionRestoreRecord,
} from "@wgw/openapi-types/versions-types";

type JmapIds = "id" | "nodeId" | "blobId";

/**
 * A version as the app keeps it. The JMAP ids are optional: the offline
 * version cache holds records listed before #3225, and the app addresses a
 * version by `versionId` (the same ULID as `id`).
 */
export type FileVersion = Omit<FileVersionRecord, JmapIds> &
  Partial<Pick<FileVersionRecord, JmapIds>>;

/** The answer of a server restore, with the restored version as the app keeps it. */
export type FileVersionRestoreResult = Omit<FileVersionRestoreRecord, "restored"> & {
  restored: FileVersion;
};

export type { FileVersionRecord };

export type {
  FileVersionBlobCheckpoint,
  FileVersionCheckpoint,
  FileVersionCheckpointUploadRequest,
  FileVersionCheckpointUploadResult,
  FileVersionCollabSaveResponse,
  FileVersionEditOp,
  FileVersionEditScript,
  FileVersionLabel,
  FileVersionScriptCheckpoint,
} from "@wgw/openapi-types/versions-types";

/**
 * One page of history as the app pages it: `nextBefore` is the opaque
 * position of the next page (`FileVersion/query` `position`), null on the last.
 */
export type FileVersionList = {
  versions: FileVersion[];
  nextBefore: string | null;
};

/** Optional request headers of `PUT /files/collaboration`. */
export const VERSION_HEADERS = {
  /** The version a browser restore came from; the save is sent at once. */
  restoredFrom: "X-Wgw-Restored-From",
  /** Comma-separated principal ids whose Yjs updates this save carries. */
  editors: "X-Wgw-Editors",
  /** The last version id of a checkpoint upload, on the first save after it. */
  mergesCheckpoint: "X-Wgw-Merges-Checkpoint",
} as const;

/**
 * Response headers of `GET /files/collaboration` (its body is the raw
 * document). With the `versionId` and `contentSha256` of the PUT JSON
 * (`FileVersionCollabSaveResponse`) they are the base of offline checkpoints.
 * Absent until version recording is on (chunk A1).
 */
export const VERSION_RESPONSE_HEADERS = {
  versionId: "X-Wgw-Version-Id",
  contentSha256: "X-Wgw-Content-Sha256",
} as const;

/**
 * Machine codes of the version methods (`code` on the JMAP error) and of the
 * collab PUT (`code` in the error body).
 */
export type VersionErrorCode =
  /** 409 on checkpoint upload: the base was thinned or adopted away (body has `headVersionId`). */
  | "base_missing"
  /** 409 on checkpoint upload: the base's content is not `baseSha256` (body has `headVersionId`). */
  | "base_changed"
  /** 422 on checkpoint upload: a rebuilt checkpoint does not match its sha256; nothing stored. */
  | "checkpoint_mismatch"
  /** 422 on checkpoint upload: more than `CHECKPOINT_MAX_PER_REQUEST` checkpoints. */
  | "too_many_checkpoints"
  /** 422 on checkpoint upload: a `blobId` not the caller's, too large, or not UTF-8 text. */
  | "checkpoint_blob_invalid"
  /** 422 on checkpoint upload: applying a script passes `MAX_DIFF_BYTES`. */
  | "checkpoint_too_large"
  /** 413 on checkpoint upload: body over `CHECKPOINT_MAX_BODY_BYTES`. */
  | "payload_too_large"
  /** 429 on version writes: over the `wgw-versions-write` limit (30 per minute per principal). */
  | "rate_limited"
  /** 422 on collab PUT: `X-Wgw-Restored-From` or `X-Wgw-Merges-Checkpoint` names another document's version. */
  | "version_not_in_file"
  /** 409 on restore: the stored version does not rebuild to its sha256 (content answers 404). */
  | "version_corrupt"
  /** 409 on collab PUT (#2446): not on the current epoch; re-read and recompute. */
  | "epoch_changed"
  /** 404: no such version, or the caller may not edit its document. */
  | "not_found"
  /** 501 from the chunk 0 stubs, until the server routes land. */
  | "not_implemented";

/**
 * Limits from the spec. The diff limits must match the PHP `LineDiff`; the
 * conformance vectors carry the same defaults.
 */
export const VERSION_LIMITS = {
  /** Rolling head: sealed 60 s after it opened… */
  HEAD_WINDOW_S: 60,
  /** …or 60 s after its last write. */
  HEAD_IDLE_S: 60,
  /** Above this many edited lines (deleted + inserted) no script is made: keyframe. */
  DIFF_EDIT_CAP: 4000,
  /** Time budget of one diff; over it, no script: keyframe. */
  DIFF_BUDGET_MS: 2000,
  /** Content larger than this (either side) is never diffed: keyframe. */
  MAX_DIFF_BYTES: 8 * 1024 * 1024,
  /** Largest JSON body the client sends in one checkpoint upload batch. */
  CHECKPOINT_BATCH_BYTES: 1024 * 1024,
  /** The server refuses a checkpoint upload body over this (413), before parsing. */
  CHECKPOINT_MAX_BODY_BYTES: 2 * 1024 * 1024,
  /** The server refuses more checkpoints than this in one request (422). */
  CHECKPOINT_MAX_PER_REQUEST: 200,
  /** Offline files cache version contents this many days back. */
  HISTORY_CACHE_DAYS: 30,
  /** Entries kept in the `collab-restores` array. */
  RESTORES_KEPT: 10,
} as const;

/** Transaction origin of a version restore applied to a live Y.Doc. */
export const VERSION_RESTORE_ORIGIN = "version-restore";

/** Root `Y.Array` that records restores, so peers can show a notice. */
export const COLLAB_RESTORES_ARRAY = "collab-restores";

/** One entry of the `collab-restores` array (the last `RESTORES_KEPT` are kept). */
export type CollabRestoreEntry = {
  /** The version that was restored. */
  versionId: string;
  /** Principal id of the person who restored it. */
  by: string;
  /** When, as an ISO 8601 UTC timestamp. */
  at: string;
};
