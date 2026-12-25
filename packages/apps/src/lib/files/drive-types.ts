import type { WorkspaceSession } from "@/lib/workspace/workspace-session";
import type {
  WgwDriveDirectoryData,
  WgwDriveDirectoryEntry,
  WgwDriveUserData,
} from "@/lib/api/wgw/types";
import type {
  DriveShare,
  DriveShareAtPath,
  DriveShareByPrincipal,
  DriveShareCreateRequest,
  DriveShareInvite,
  DriveShareInviteCreateRequest,
  DriveSharePrincipalEntry,
  DriveShareRevokeAllPublicResult,
  DriveShareUpdateRequest,
  DriveSharedWithMeEntry,
} from "@wgw/openapi-types/drive-types";
import type { DriveUploadQueueSnapshot } from "@/lib/offline/drive/upload/drive-upload-subscription";
import type { DriveUploadBatchConflicts } from "@/lib/offline/drive/upload/drive-upload-conflicts";
import type { DriveUploadBatchQuestions } from "@/lib/offline/drive/upload/drive-upload-batch-questions";
import type { DriveUploadTreeInput } from "@/lib/offline/drive/upload/drive-upload-folder-enqueue";
import type {
  DriveUploadConflictChoice,
  DriveUploadReplaceTarget,
  DriveUploadSpaceCheck,
} from "@/lib/offline/drive/upload/drive-upload-schema";

export type DriveUIData = {
  user: WgwDriveUserData;
  cwd: string;
  directory: WgwDriveDirectoryData;
};

export type DriveAppBootstrap = {
  data: DriveUIData;
  session: WorkspaceSession;
};

export type DriveMutationOpts = {
  signal?: AbortSignal;
  /** When false, skip listing refresh after create (e.g. hidden `.Trash` bootstrap). */
  refreshState?: boolean;
};

export type DriveShareMutationOpts = {
  signal?: AbortSignal;
};

export type DriveShareOperations = {
  getAtPath: (path: string, opts?: { signal?: AbortSignal }) => Promise<DriveShareAtPath>;
  getByPrincipal: (
    principal: string,
    scope?: string,
    opts?: { signal?: AbortSignal },
  ) => Promise<DriveShareByPrincipal>;
  searchPrincipals: (
    query: string,
    opts?: { signal?: AbortSignal },
  ) => Promise<DriveSharePrincipalEntry[]>;
  /** Paths shared with the current user via active member grants. */
  listSharedWithMe: (opts?: { signal?: AbortSignal }) => Promise<DriveSharedWithMeEntry[]>;
  createShare: (
    body: DriveShareCreateRequest,
    opts?: DriveShareMutationOpts,
  ) => Promise<DriveShare>;
  patchShare: (
    shareId: string,
    body: DriveShareUpdateRequest,
    opts?: DriveShareMutationOpts,
  ) => Promise<DriveShare>;
  deleteShare: (shareId: string, opts?: DriveShareMutationOpts) => Promise<void>;
  createInvite: (
    shareId: string,
    body: DriveShareInviteCreateRequest,
    opts?: DriveShareMutationOpts,
  ) => Promise<DriveShareInvite>;
  deleteInvite: (shareId: string, inviteId: string, opts?: DriveShareMutationOpts) => Promise<void>;
  /** Send a pending invitation again; the old link stops working. */
  resendInvite: (
    shareId: string,
    inviteId: string,
    opts?: DriveShareMutationOpts,
  ) => Promise<DriveShareInvite>;
  revokeAllPublic: (
    path: string,
    opts?: DriveShareMutationOpts,
  ) => Promise<DriveShareRevokeAllPublicResult>;
};

export type DriveUploadProgress = {
  uploadedBytes: number;
  totalBytes: number;
  uploadedChunks: number;
  totalChunks: number;
  currentFileName: string;
  filesCompleted: number;
  filesTotal: number;
};

export type DriveUnifiedSearchResult = {
  id: number;
  sourceType: string;
  sourceKey: string;
  title: string;
  category?: string | null;
  snippet?: string | null;
  size: number;
  /** Unix seconds of the last modification (used for the Modified column). */
  modifiedAt?: string | null;
  /** Optional browse metadata (e.g. `hasShares` for shared indicators). */
  metadata?: Record<string, unknown>;
  /** FileNode id for a file result the server has indexed (#1976). */
  nodeId?: string;
};

export type { DriveUploadQueueSnapshot };

export type DriveAPIOperations = {
  refreshState: (opts?: { signal?: AbortSignal }) => Promise<DriveUIData>;
  changeDir: (to: string, opts?: { signal?: AbortSignal }) => Promise<DriveUIData>;
  /**
   * `changeDir` for a folder that is already open, after the change stamped
   * `wave` (`subscribeDriveRemoteChanges`). Tabs of one browser that show the
   * same folder share one fetch. Absent where tabs do not share (guests, mock).
   */
  refreshDir?: (to: string, opts: { signal?: AbortSignal; wave: number }) => Promise<DriveUIData>;
  /** List a directory without updating the session working directory. */
  listDirectory: (at: string, opts?: { signal?: AbortSignal }) => Promise<DriveUIData>;
  /**
   * Offline-cached listing for `at` without a network call, or null when the
   * folder has no cached rows. Lets folder views paint before `changeDir`.
   */
  readCachedDirectory?: (at: string) => Promise<DriveUIData | null>;
  /**
   * True when every Drive view reads the device's file tree (`drive_entries`,
   * #2063): members on the live API. Guests and mocks list from the server.
   */
  localTree?: boolean;
  /** List raw directory children, including dot-prefixed names such as `.Trash`. */
  listAllDirectoryEntries?: (
    at: string,
    opts?: { signal?: AbortSignal },
  ) => Promise<WgwDriveDirectoryEntry[]>;
  search: (
    query: string,
    opts?: { limit?: number; signal?: AbortSignal },
  ) => Promise<WgwDriveDirectoryEntry[]>;
  createFolder: (
    input: { cwd: string; name: string },
    opts?: DriveMutationOpts,
  ) => Promise<DriveUIData>;
  createFile: (
    input: { cwd: string; name: string },
    opts?: DriveMutationOpts,
  ) => Promise<DriveUIData>;
  renameItem: (
    input: { destination: string; from: string; to: string },
    opts?: DriveMutationOpts,
  ) => Promise<DriveUIData>;
  deleteItems: (paths: string[], opts?: DriveMutationOpts) => Promise<DriveUIData>;
  downloadFile: (path: string, opts?: { signal?: AbortSignal }) => Promise<void>;
  /** *Download* on a folder (one zip) (#1621). Absent where folders cannot be downloaded (guests). */
  downloadFolder?: (path: string, opts?: { signal?: AbortSignal }) => Promise<void>;
  /**
   * *Download* on several selected items: one zip named `name` (#1905).
   * Absent where folders cannot be downloaded (guests).
   */
  downloadSelection?: (
    paths: string[],
    name: string,
    opts?: { signal?: AbortSignal },
  ) => Promise<void>;
  readFileBlob: (path: string, opts?: { signal?: AbortSignal }) => Promise<Blob>;
  checkUploadReady: (opts?: { signal?: AbortSignal }) => Promise<void>;
  listStars: (opts?: { signal?: AbortSignal }) => Promise<string[]>;
  /**
   * One page of every file across the viewer's drives (All Files), newest first.
   * Absent for guests: All Files then lists the files already loaded.
   */
  listAllFiles?: (
    input: { offset: number; limit: number },
    opts?: { signal?: AbortSignal },
  ) => Promise<{ entries: WgwDriveDirectoryEntry[]; nextOffset: number; hasMore: boolean }>;
  listEntriesByPaths: (
    paths: string[],
    opts?: { signal?: AbortSignal },
  ) => Promise<WgwDriveDirectoryEntry[]>;
  setStar: (
    input: { path: string; starred: boolean },
    opts?: { signal?: AbortSignal },
  ) => Promise<void>;
  /**
   * Add and remove tags on one file or folder (#2402), as a delta. Resolves with the
   * tags it has now. Absent where tags are not offered (guests, the mock API).
   */
  setTags?: (
    input: { path: string; tagsAdd?: string[]; tagsRemove?: string[] },
    opts?: { signal?: AbortSignal },
  ) => Promise<string[]>;
  /**
   * The same tag delta on many items in one request (bulk tagging, #2402). `nodeId` skips the
   * path lookup. Resolves with the tags each item has now, by path.
   */
  setTagsBulk?: (
    input: {
      items: { path: string; nodeId?: string }[];
      tagsAdd?: string[];
      tagsRemove?: string[];
    },
    opts?: { signal?: AbortSignal },
  ) => Promise<Map<string, string[]>>;
  uploadFiles: (
    input: { cwd: string; files: File[] },
    opts?: {
      signal?: AbortSignal;
      onProgress?: (progress: DriveUploadProgress) => void;
    },
  ) => Promise<DriveUIData>;
  /**
   * Signed-in Drive with the offline layer: store picked files on the device
   * as one batch waiting for the batch dialog (placeholders show at once).
   * Without it, the upload action falls back to `uploadFiles`. With `tree`
   * (a picked or dropped folder, #1620) the tree is queued instead of `files`.
   */
  enqueueUploads?: (input: { cwd: string; files: File[]; tree?: DriveUploadTreeInput }) => Promise<{
    batchId: string;
    itemIds?: string[];
    /** Folder items of a `tree`, parents first. */
    folderIds?: string[];
    spaceCheck?: DriveUploadSpaceCheck;
    /** What the batch dialog asks; without it (or all null) the batch is released at once. */
    questions?: DriveUploadBatchQuestions;
  }>;
  /** Hand a queued batch to the background uploader with the dialog's answers. */
  releaseUploadBatch?: (batchId: string, answers: DriveUploadBatchAnswers) => Promise<void>;
  /**
   * The batch's name conflicts against the known listing, and which choices
   * the batch dialog may offer (*Replace* only with the server's version check).
   */
  describeUploadConflicts?: (batchId: string) => Promise<DriveUploadBatchConflicts>;
  /**
   * Batches waiting for an answer whose tab is gone (closed or reloaded with
   * the dialog open). This tab takes them over and asks again.
   */
  claimUnansweredUploadBatches?: () => Promise<
    { batchId: string; itemIds: string[]; questions: DriveUploadBatchQuestions }[]
  >;
  /** *Cancel* in the batch dialog: drop the batch, its placeholders, and its files. */
  cancelUploadBatch?: (batchId: string) => Promise<void>;
  /** The user has seen a batch's notices (e.g. a *Replace* that kept both). */
  dismissUploadNotices?: (batchId: string) => Promise<void>;
  /**
   * Drop one `queued` or `failed` file with its placeholder; a folder id drops
   * everything below it too. False while something in it is uploading.
   */
  removeQueuedUpload?: (itemId: string) => Promise<boolean>;
  /**
   * *Retry* on one failed file or folder (with its failed parent folders, and
   * on a folder what failed below it). False when nothing could go back.
   */
  retryQueuedUpload?: (itemId: string) => Promise<boolean>;
  /**
   * *Download* on a file that is still queued or uploading: saves this
   * device's copy. False when it finished or was removed in the meantime.
   */
  downloadQueuedUpload?: (itemId: string) => Promise<boolean>;
  /** *Retry all failed* in the Uploads view. Resolves to how many went back to the queue. */
  retryAllFailedUploads?: () => Promise<number>;
  /**
   * Send a queued or failed file (e.g. `target_missing`) to the folder at
   * `cwd`, keeping its stored file. False while it is uploading or once gone.
   */
  retargetQueuedUpload?: (itemId: string, cwd: string) => Promise<boolean>;
  /**
   * *Retry* on a queue paused because the server is full: the files that hit
   * the full server go back to the queue. Resolves to how many.
   */
  resumeUploadQueue?: () => Promise<number>;
  /** Called after every upload queue change in any tab. Returns an unsubscribe. */
  subscribeUploadQueue?: (listener: () => void) => () => void;
  /**
   * Every queued, uploading, and failed file across folders, in every open
   * tab: called with the current snapshot, then after each change.
   */
  watchUploadQueue?: (listener: (snapshot: DriveUploadQueueSnapshot) => void) => () => void;
};

export type DriveUploadBatchAnswers = {
  /** For files the device offline rule would not keep on its own. */
  keepOffline: "remove" | "keep";
  /** Only when the batch had name conflicts; one choice for all of them. */
  conflict?: DriveUploadConflictChoice;
  /** *Replace*: per colliding item, the existing file as the user saw it. */
  replaceTargets?: Readonly<Record<string, DriveUploadReplaceTarget>>;
  /** Folder upload: the answer to `questions.folders` (default *Keep both*). */
  folderConflict?: "merge" | "keep_both";
};
