/**
 * Concrete shapes for WeGotWorkspace `/api/v1` notes, settings and admin payloads.
 * Built on top of generated OpenAPI aliases with app-specific narrowing where needed.
 */

import type {
  SettingsUserGroup,
  SettingsUserProfile,
  SettingsUserSettings,
} from "@wgw/openapi-types/settings-types";
import type {
  AdminAppsSettings,
  AdminGroupCreateRequest,
  AdminGroupSummary,
  AdminGroupUpdateRequest,
  AdminMailSettings,
  AdminSettingsSaveRequest,
  AdminSecurityWarning,
  AdminStateResponse,
  AdminUserCreateRequest,
  AdminUserSummary,
  AdminUserUpdateRequest,
  AdminRtcSettings,
  AdminWebdavSettings,
  UpdateApplyRequest,
  UpdateApplyResponse,
  UpdateBackupItem,
  UpdateLogResponse,
  UpdateStateResponse,
} from "@wgw/openapi-types/admin-types";
import type {
  DriveChangeDirRequest,
  DriveCreateRequest,
  DriveCwdResponse,
  DriveDeleteItem,
  DriveDeleteItemsRequest,
  DriveDirectoryData,
  DriveDirectoryEntry,
  DriveEntryType,
  DriveGetDirRequest,
  DriveListingResponse,
  DriveMutationResponse,
  DriveMutationResult,
  DriveRenameRequest,
  DriveRootPath,
  DriveSearchRequest,
  DriveSharedWithMeEntry,
} from "@wgw/openapi-types/drive-types";
import type { components } from "@wgw/openapi-types/openapi-types";
import type {
  MeetChatRequest,
  MeetJoinRequest,
  MeetJoinResponse,
  MeetLeaveRequest,
  MeetPeer,
  MeetPollRequest,
  MeetPollResponse,
  MeetSendRequest,
  MeetSignalEnvelope,
} from "@wgw/openapi-types/meet-types";
import type {
  InstallerAction,
  InstallerActionPayload,
  InstallerActionRequest,
  InstallerActionResponse,
  InstallerBootstrapResponse,
  InstallerCheck,
  InstallerDbDriver,
  InstallerDbState,
  InstallerErrorCode,
  InstallerRuntimeState,
  InstallerStep,
} from "@wgw/openapi-types/installer-types";

/** Local note row after the `/notes/*` REST sunset (FileNode projection + collab). */
export type WgwNoteItem = {
  id: string;
  notebook: string;
  username?: string;
  body?: string;
  tags?: string[];
  starred?: boolean;
  archived?: boolean;
  updatedAt?: string;
  /** File mtime; advances on body collab saves. Optional on older payloads. */
  contentUpdatedAt?: string;
  scope?: "personal" | "group";
  groupSlug?: string | null;
  /** Outgoing share indicators from list annotation (optional). */
  hasShares?: boolean;
  hasPublicShare?: boolean;
  hasTeamShare?: boolean;
};

export type WgwNoteUpsertRequest = {
  id?: string;
  /** Omitted when this PATCH must not move the note. Create still sends it. */
  notebook?: string;
  /** REST collection id — preferred over name when looking up the dest notebook. */
  notebookId?: string;
  title?: string | null;
  body?: string;
  tags?: string[];
  /** Sent as `categoriesAdd`. Omit `tags` when this is set. */
  tagsAdd?: string[];
  /** Sent as `categoriesRemove`. Omit `tags` when this is set. */
  tagsRemove?: string[];
  starred?: boolean;
  archived?: boolean;
  groupSlug?: string | null;
  /** REST If-Match token (`etag`). Required on live metadata PATCH. */
  etag?: string;
};

/** The JMAP `UserSettings` singleton (urn:wgw:jmap:settings, #3221). */
export type WgwUserSettings = SettingsUserSettings;
/**
 * The settings as the apps read them: the `UserSettings` profile fields under `user`, the rest
 * as they are. The shape of the former `GET /settings/state`, kept so callers did not change.
 */
export type WgwSettingsStateResponse = Pick<
  SettingsUserSettings,
  "groups" | "isAdmin" | "logoutUrl" | "mcpEnabled" | "mfa"
> & { user: SettingsUserProfile };
export type WgwSettingsUserProfile = SettingsUserProfile;
export type WgwSettingsUserGroup = SettingsUserGroup;

export type WgwAdminStateResponse = AdminStateResponse;
export type WgwAdminSecurityWarning = AdminSecurityWarning;
export type WgwAdminUserSummary = AdminUserSummary;
export type WgwAdminGroupSummary = AdminGroupSummary;
export type WgwAdminMailSettings = AdminMailSettings;
export type WgwAdminRtcSettings = AdminRtcSettings;
export type WgwAdminAppsSettings = AdminAppsSettings;
export type WgwAdminWebdavSettings = AdminWebdavSettings;
export type WgwAdminSettingsSaveRequest = AdminSettingsSaveRequest;
export type WgwAdminUserCreateRequest = AdminUserCreateRequest;
export type WgwAdminUserUpdateRequest = AdminUserUpdateRequest;
export type WgwAdminGroupCreateRequest = AdminGroupCreateRequest;
export type WgwAdminGroupUpdateRequest = AdminGroupUpdateRequest;
export type WgwUpdateStateResponse = UpdateStateResponse;
export type WgwUpdateProgressResponse = Pick<
  UpdateStateResponse,
  | "inProgress"
  | "phase"
  | "current"
  | "download"
  | "phaseProgress"
  | "cancelRequested"
  | "cancelAllowed"
>;
export type WgwUpdateApplyRequest = UpdateApplyRequest;
export type WgwUpdateApplyResponse = UpdateApplyResponse;
export type WgwUpdateLogResponse = UpdateLogResponse;
export type WgwUpdateBackupItem = UpdateBackupItem;
export type WgwAdminStorageResponse = {
  usedBytes: number;
  fileCount: number;
  diskFreeBytes: number | null;
  kinds: { kind: string; fileCount: number; bytes: number }[];
};
export type WgwSearchReindexStateResponse = {
  inProgress: boolean;
  phase: string | null;
  phaseProgress: {
    completed: number;
    total: number;
    percent: number;
    updatedAt: string;
  } | null;
  cancelRequested: boolean;
  lastResult: {
    ok: boolean;
    message: string;
    finishedAt: string | null;
  } | null;
  logLines: string[];
};
export type WgwDriveEntryType = DriveEntryType;
export type WgwDriveRootPath = DriveRootPath;
/**
 * Why a queued upload failed (#1520). `too_large`: refused even at the
 * smallest part size. `quota`: the device refused to store the file.
 * `server_full`: 507 or `overQuota`; pauses the whole queue. `auth`: a 401
 * (sign in again). `forbidden`: a 403, e.g. write access to the folder is
 * gone; never retried, no sign-in. `target_missing`: the target folder was
 * deleted or trashed. `no_local_copy`: a direct upload whose bytes are gone
 * after a reload. `insecure_context`: a large file on an `http://` install
 * (#1519). `transient`: server or network hiccups that kept coming back after
 * the retries with backoff. `permanent`: anything else retrying will not fix.
 */
export type WgwDriveUploadErrorCode =
  | "too_large"
  | "quota"
  | "server_full"
  | "auth"
  | "forbidden"
  | "target_missing"
  | "no_local_copy"
  | "insecure_context"
  | "transient"
  | "permanent";
/** UI-only marker on a cached placeholder row for a file still in the upload queue. */
export type WgwDriveUploadPlaceholder = {
  /** Upload queue item id. */
  id: string;
  batchId: string;
  status: "queued" | "uploading" | "failed";
  /** Set while `status` is `failed`. */
  reason?: WgwDriveUploadErrorCode;
};
/**
 * Signed-in listings add `nodeId` from JMAP. The guest REST listing leaves it
 * unset: guests have no offline cache, so the id is not backfilled there.
 */
export type WgwDriveDirectoryEntry = Omit<DriveDirectoryEntry, "time" | "modifiedAt"> & {
  /**
   * Last change in Unix seconds: the app's own field. The REST listing sends
   * `modifiedAt` (ISO 8601); `driveEntryFromRest` converts it (#3137).
   */
  time: number;
  nodeId?: string;
  /**
   * The file's version as the listing saw it (signed-in JMAP listings only).
   * A *Replace* sends it back as `expectedBlobId`.
   */
  blobId?: string;
  /** The server is still hashing a file that arrived outside WGW: no *Replace*. */
  contentHashPending?: boolean;
  /** Tags on the file or folder (#2402); absent when it has none. */
  tags?: string[];
  upload?: WgwDriveUploadPlaceholder;
};
/** A REST listing row (`/files/children`, guests only) as the server sends it. */
export type WgwDriveRestEntry = DriveDirectoryEntry;
/** A Shared with me row in the app's shape: its entry carries `time` like a listing row. */
export type WgwDriveSharedWithMeEntry = Omit<DriveSharedWithMeEntry, "entry"> & {
  entry?: WgwDriveDirectoryEntry;
};
/** Listing rows may carry the UI-only FileNode id. The OpenAPI schema does not. */
export type WgwDriveDirectoryData = Omit<DriveDirectoryData, "files"> & {
  files: WgwDriveDirectoryEntry[];
};
export type WgwDriveGetDirRequest = DriveGetDirRequest;
export type WgwDriveSearchRequest = DriveSearchRequest;
export type WgwDriveChangeDirRequest = DriveChangeDirRequest;
export type WgwDriveCreateRequest = DriveCreateRequest;
export type WgwDriveRenameRequest = DriveRenameRequest;
export type WgwDriveDeleteItem = DriveDeleteItem;
export type WgwDriveDeleteItemsRequest = DriveDeleteItemsRequest;
/** The signed-in user's Drive context: the Session's drive-context account capability (#3222). */
export type WgwDriveUserData = {
  username: string;
  name: string;
  role: "user" | "guest" | "admin";
  roots: string[];
};
export type WgwDriveListingResponse = DriveListingResponse;
export type WgwDriveCwdResponse = DriveCwdResponse;
export type WgwDriveMutationResult = DriveMutationResult;
export type WgwDriveMutationResponse = DriveMutationResponse;
export type WgwMeetPeer = MeetPeer;
export type WgwMeetSignalEnvelope = MeetSignalEnvelope;
export type WgwMeetRoomStatusRequest = {
  room: string;
};
export type WgwMeetRoomStatusResponse = {
  reserved: boolean;
  active: boolean;
  ownerPrincipal?: string;
  createdBy?: string;
  expiresAt?: string | null;
};
export type WgwMeetReserveRoomRequest = {
  room: string;
  ownerPrincipal: string;
  expiresAt?: string | null;
};
export type WgwMeetPatchRoomRequest = {
  room: string;
  expiresAt: string | null;
};
export type WgwMeetJoinRequest = MeetJoinRequest;
export type WgwMeetJoinResponse = MeetJoinResponse;
export type WgwMeetPollRequest = MeetPollRequest;
export type WgwMeetPollResponse = MeetPollResponse;
export type WgwMeetSendRequest = MeetSendRequest;
/** `POST /rooms/{roomId}/events` answers the sender's pending mailbox, like a poll. */
export type WgwMeetSendResponse = components["schemas"]["RtcPollResponse"];
export type WgwMeetLeaveRequest = MeetLeaveRequest;
export type WgwMeetChatRequest = MeetChatRequest;
export type WgwInstallerStep = InstallerStep;
export type WgwInstallerDbDriver = InstallerDbDriver;
export type WgwInstallerDbState = InstallerDbState;
export type WgwInstallerCheck = InstallerCheck;
export type WgwInstallerRuntimeState = InstallerRuntimeState;
export type WgwInstallerBootstrapResponse = InstallerBootstrapResponse;
export type WgwInstallerAction = InstallerAction;
export type WgwInstallerActionPayload = InstallerActionPayload;
export type WgwInstallerActionRequest = InstallerActionRequest;
export type WgwInstallerActionResponse = InstallerActionResponse;
export type WgwInstallerErrorCode = InstallerErrorCode;
