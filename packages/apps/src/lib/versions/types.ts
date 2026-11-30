/**
 * Version history contract shared by the client chunks of Epic #2399
 * (.agents/specs/2399-version-history/spec.md).
 *
 * Wire types come from the OpenAPI contract (`pnpm check:api-types` keeps the
 * generated module in sync); this file adds the client-side names the spec
 * fixes: headers, error codes, limits and the Yjs names of a restore.
 */
export type {
  FileVersion,
  FileVersionBaseMissingError,
  FileVersionBlobCheckpoint,
  FileVersionCheckpoint,
  FileVersionCheckpointUploadRequest,
  FileVersionCheckpointUploadResponse,
  FileVersionCheckpointUploadResult,
  FileVersionCreateRequest,
  FileVersionDataResponse,
  FileVersionEditOp,
  FileVersionEditScript,
  FileVersionLabel,
  FileVersionList,
  FileVersionListResponse,
  FileVersionRestoreResponse,
  FileVersionRestoreResult,
  FileVersionScriptCheckpoint,
  FileVersionUpdateRequest,
} from "@wgw/openapi-types/versions-types";

/** Optional request headers of `PUT /files/collaboration`. */
export const VERSION_HEADERS = {
  /** The version a browser restore came from; the save is sent at once. */
  restoredFrom: "X-Wgw-Restored-From",
  /** Comma-separated principal ids whose Yjs updates this save carries. */
  editors: "X-Wgw-Editors",
  /** The last version id of a checkpoint upload, on the first save after it. */
  mergesCheckpoint: "X-Wgw-Merges-Checkpoint",
} as const;

/** Machine codes (`code` in the error body) of the version routes and the collab PUT. */
export type VersionErrorCode =
  /** 409 on checkpoint upload: the base was thinned or adopted away (body has `headVersionId`). */
  | "base_missing"
  /** 422 on checkpoint upload: a rebuilt checkpoint does not match its sha256; nothing stored. */
  | "checkpoint_mismatch"
  /** 422 on collab PUT: `X-Wgw-Restored-From` or `X-Wgw-Merges-Checkpoint` names another document's version. */
  | "version_not_in_file"
  /** 409 on content or restore: the stored version does not rebuild to its sha256. */
  | "version_corrupt"
  /** 409 on collab PUT (#2446): not on the current epoch; re-read and recompute. */
  | "epoch_changed"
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
  /** Largest JSON body of one checkpoint upload batch. */
  CHECKPOINT_BATCH_BYTES: 1024 * 1024,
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
