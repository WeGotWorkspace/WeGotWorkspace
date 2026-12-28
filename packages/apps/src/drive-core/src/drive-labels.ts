import { filesBrowserSidebarLabels } from "@/drive-core/src/files-browser-sidebar";
import type { DriveFile } from "@/lib/files/drive-models";
import { workspaceLabels } from "@/lib/workspace/workspace-labels";

export const driveLabels = {
  /** Primary AppSidebar home (SST with Docs; Docs uses "All Docs"). */
  sidebarHome: filesBrowserSidebarLabels.homeDrive,
  /**
   * Personal-drive display label (sidebar, breadcrumbs, location, pickers).
   * UI path key remains `"My Drive"`; string SST is {@link filesBrowserSidebarLabels.personalDrive}.
   */
  sidebarMyDrive: filesBrowserSidebarLabels.personalDrive,
  sidebarSharedWithMe: filesBrowserSidebarLabels.sharedWithMe,
  sidebarRecent: filesBrowserSidebarLabels.recent,
  sidebarStarred: filesBrowserSidebarLabels.starred,
  sidebarTrash: filesBrowserSidebarLabels.trash,
  /** The drives section title (Docs shares it). */
  sidebarSharedDrives: "Drives",
  /** Section of the Project folders (#818). */
  sidebarProjects: "Project Folders",
  /** Sidebar section listing the tags in use (#2402). */
  sidebarTags: "Tags",
  /** Root label for Team drives; the UI path segment stays `Groups`. */
  teamsRoot: filesBrowserSidebarLabels.teamsRoot,
  searchPlaceholder: "Search in Drive...",
  searchViewTitle: "Search",
  listColumnName: "Name",
  listColumnLocation: "Location",
  /** Caption of the folder path row in the New, Move and image pickers. */
  pickerLocationLabel: "Location",
  /** *New folder* in the footer of every folder picker (Move, Save, Choose folder). */
  pickerNewFolder: "New folder",
  /** Name field of the folder being created in the list. */
  pickerNewFolderNameLabel: "New folder name",
  /** Why *New folder* is off where the viewer cannot add folders. */
  pickerNewFolderReadOnly: "You can't add folders here",
  /** Why *New folder* is off above a drive (no folder is open yet). */
  pickerNewFolderOpenFolder: "Open a drive or folder first",
  /** The chevron at a folder row's end in a picker: opens it with one tap. */
  pickerOpenFolder: (name: string) => `Open ${name}`,
  pickerNewFolderExists: (name: string) => `A folder named “${name}” already exists here`,
  pickerNewFolderInvalid: "A folder name can't contain a slash",
  pickerNewFolderFailed: "The folder could not be created. Check your connection and try again.",
  gridSectionFolders: "Folders",
  gridSectionFiles: "Files",
  listColumnLastModified: "Last modified",
  listColumnKind: "Kind",
  listColumnSize: "Size",
  listColumnActions: "Actions",
  uploadsColumnStatus: "Status",
  listColumnOffline: "Offline",
  emptyFolder: "This folder is empty",
  allFilesEmpty: "No files yet",
  allFilesLoading: filesBrowserSidebarLabels.listLoading,
  folderListingLoading: "Loading folder…",
  /** Offline before this view synced to the device (#2063): never "empty". */
  notAvailableOffline: "Not available offline yet",
  notAvailableOfflineHint: "Open Drive once while you're online. After that it works offline too.",
  /** Online after the first sync: the tree does not hold this folder (moved, deleted, or a stale link). */
  folderMissing: "This folder isn't here any more",
  folderMissingHint: "It may have been moved or deleted.",
  /** A share-link guest's folder listing failed: never shown as empty. */
  folderListingFailed: "This folder could not be loaded",
  folderListingRetry: "Try again",
  dropUploadHint: "Drop files to upload to",
  newButton: "New",
  /** Chevron menu on the sidebar segmented New control. */
  newButtonMenu: workspaceLabels.list.moreCreateOptions,
  newFolder: "New folder",
  uploadFiles: "Upload files",
  uploadFolder: "Upload folder",
  /** Status of a file in the upload queue (placeholder row, ring, Uploads view). */
  uploadState: {
    waiting: "Waiting to upload",
    waitingOffline: "Waiting for a connection",
    waitingForAnswer: "Waiting for your answer",
    waitingServerFull: "Waiting for space on the server",
    uploading: "Uploading",
    assembling: "Finishing on the server",
    failed: "Upload failed",
  },
  /** Why an upload failed, shown after "Upload failed". */
  uploadFailedReason: {
    too_large: "Too large to upload",
    quota: "No room on this device",
    server_full: "The server is full",
    auth: "Sign in again to upload",
    forbidden: "You can no longer add files to this folder",
    target_missing: "The folder no longer exists",
    no_local_copy: "File no longer on this device",
    insecure_context: "Large files need a secure connection (https)",
    transient: "The server kept failing",
    permanent: "Server did not accept it",
  },
  /** After a `no_local_copy` or `quota` reason: the bytes are gone. */
  uploadAddAgain: "Add the file again",
  /** Short note on a file uploading straight from memory (device storage fallback). */
  uploadNotOnDevice: "Not saved on this device",
  uploadNotOnDeviceDetail:
    "This file is not saved on this device, so it won't survive going offline or a reload. Keep this tab open until it is uploaded.",
  /** Accessible name of the progress ring. */
  uploadRingName: (fileName: string) => `Upload of ${fileName}`,
  uploadPercent: (percent: number) => `${percent}%`,
  uploadRetry: workspaceLabels.dialog.retry,
  uploadRetryAll: "Retry all failed",
  uploadRemove: workspaceLabels.dialog.remove,
  /** Description on actions a placeholder cannot do yet (open, share, move, rename…). */
  uploadActionUnavailable: "Available after the upload",
  uploadOpenUnavailable: "This file is still uploading. You can open it once it is uploaded.",
  /** Toast when files are queued: nothing is on the server yet. */
  uploadAddedToast: (count: number) => `Added ${fileCount(count)} to uploads`,
  /** Folder upload (#1620): a folder with no files in it, so no file count. */
  uploadFolderAddedToast: "Added the folder to uploads",
  /** Folder upload: names Drive leaves out (.DS_Store, Thumbs.db, hidden folders). */
  uploadSkippedToast: (count: number) =>
    `Left out ${count === 1 ? "1 hidden or system item" : `${count} hidden or system items`}, like .DS_Store`,
  /** Folder row: files below it that failed. */
  uploadFolderFailed: (count: number) => `${fileCount(count)} failed`,
  /** Toast once a batch has finished. */
  uploadDoneToast: (count: number) => `Uploaded ${fileCount(count)}`,
  uploadPartlyDoneToast: (done: number, total: number) =>
    `Uploaded ${done} of ${fileCount(total)}. See Uploads for the rest.`,
  uploadFailedToast: (count: number) =>
    `${count === 1 ? "1 file" : `${count} files`} could not be uploaded. See Uploads.`,
  /** Toast when a direct upload starts (no queue: mock, guest). */
  uploadingFile: (fileName: string) => `Uploading ${fileName}`,
  uploadingFiles: (count: number) => `Uploading ${fileCount(count)}`,
  /** Screen reader announcements (polite live region). */
  uploadAnnounceStarted: (fileName: string) => `Uploading ${fileName}`,
  uploadAnnounceProgress: (fileName: string, percent: number) =>
    `Uploading ${fileName}, ${percent}%`,
  uploadAnnounceDone: (fileName: string) => `${fileName} uploaded`,
  uploadAnnounceFailed: (fileName: string, reason: string) =>
    `${fileName} could not be uploaded: ${reason}`,
  sidebarUploads: filesBrowserSidebarLabels.uploads,
  /** Accessible text of the Uploads sidebar badge. */
  uploadsBadge: (count: number, failed: number) =>
    failed > 0 ? `${fileCount(count)}, ${failed} failed` : fileCount(count),
  uploadsCount: (count: number) => fileCount(count),
  uploadsFailedCount: (failed: number) => `${failed} failed`,
  uploadsAllDone: "All uploads are done",
  uploadsTargetFolder: (folder: string) => `Uploading to ${folder}`,
  uploadsNoMatch: "No uploads match your search",
  newMarkdown: "New document",
  newSpreadsheet: "New spreadsheet",
  gridView: "Grid view",
  fileTypeFilter: "Filter by file type",
  fileTypeFilterHeading: "Show",
  fileTypeAll: "All files",
  fileTypeDocuments: "Documents",
  fileTypeSpreadsheets: "Spreadsheets",
  fileTypePdfs: "PDFs",
  fileTypeImages: "Images",
  fileTypeOther: "Other files",
  listView: "List view",
  detailPanelToggle: "Details panel",
  /** DocsCollabSidebarPanel title for the file detail side panel. */
  detailSidebarTitle: "Details",
  detailClosePanel: "Close",
  /** Empty body when the details panel is open with no file selected. */
  detailEmpty: "Select a file to see its details.",
  /** Details panel label above the count when several items are selected. */
  detailMultipleSelection: "Multiple selection",
  selectionDone: workspaceLabels.dialog.done,
  selectionStar: "Star",
  /** Selection bar action: tag every selected item at once (#2402). */
  selectionTag: "Tag",
  tagsBulkTitle: (count: number) => (count === 1 ? "Tag 1 item" : `Tag ${count} items`),
  /** Selection bar Tag, when every selected item is read-only. */
  tagsNoneWritable: "You can't change the tags of the selected items.",
  tagsBulkDescription: (skipped: number) =>
    skipped > 0
      ? `Changes apply to every selected item you may tag. ${skipped} ${skipped === 1 ? "item is" : "items are"} read-only and left out.`
      : "Changes apply to every selected item and are saved as you make them.",
  selectionMove: workspaceLabels.dialog.move,
  selectionDownload: "Download",
  selectionMoveToTrash: "Move to trash",
  selectionDeletePermanently: "Delete permanently",
  detailOpen: "Open",
  detailDownload: "Download",
  detailStar: "Star",
  detailUnstar: "Unstar",
  detailRename: "Rename",
  renameDialogTitle: "Rename item",
  renameDialogDescription: "Enter a new name. File extensions cannot be changed.",
  renameDialogDescriptionFolder: "Enter a new name for this folder.",
  renameAction: "Rename",
  cancel: workspaceLabels.dialog.cancel,
  detailMove: workspaceLabels.dialog.move,
  detailShare: "Share",
  /** Details panel: the tags on the file or folder (#2402). */
  detailTags: "Tags",
  /** Row "+n" button: opens the list of every tag on the item. */
  tagsShowAll: (count: number) => `Show all ${count} tags`,
  /** The Tags cell as a button: names its tags, so a screen reader hears them too. */
  tagsEditRow: (tags: readonly string[]) =>
    tags.length > 0 ? `Edit tags: ${tags.join(", ")}` : "Edit tags",
  /** Details panel metadata row: where the item lives (drive or folder). */
  detailLocation: "Location",
  /** Tags dialog (Docs, from the row menu): what it is for, and its close button. */
  tagsDialogDescription: "Add or remove tags. Changes are saved as you make them.",
  tagsDialogDone: "Done",
  tagAdd: "New tag",
  tagAddAria: "Add a tag",
  tagRemoveAria: (label: string) => `Remove tag ${label}`,
  tagRejectHint: "Tags use the letters a to z and hyphens.",
  detailDelete: workspaceLabels.dialog.delete,
  folderPickerDrivesRoot: "Drives",
  moveDialogTitle: "Move to folder",
  moveDialogDescription:
    "Browse folders like in Drive. Click to select a destination, double-click to open a folder.",
  moveDialogSearchPlaceholder: "Search folders…",
  moveDialogEmpty: "No folders match your search.",
  moveDialogCancel: workspaceLabels.dialog.cancel,
  moveDialogConfirm: "Move here",
  fileSelectDialogTitle: "Insert image",
  fileSelectDialogDescription:
    "Browse folders like in Drive. Click an image to select it, double-click a folder to open it.",
  fileSelectDialogInsert: "Insert",
  fileSelectEmpty: "No images in this folder",
  createMarkdownDialogTitle: "New document",
  createSpreadsheetDialogTitle: "New spreadsheet",
  /** Empty: the fields say it. Docs imports fill it with the file being imported. */
  createMarkdownDialogDescription: "",
  createMarkdownDialogNamePlaceholder: workspaceLabels.dialog.nameField,
  createMarkdownDialogCancel: workspaceLabels.dialog.cancel,
  createMarkdownDialogConfirm: workspaceLabels.dialog.create,
  createFolderDialogTitle: "New folder",
  createFolderDialogDescription: "Choose a name and where the folder goes.",
  createFolderDialogNamePlaceholder: "Folder name",
  createFolderDialogConfirm: "Create folder",
  offlineMakeAvailable: "Make available offline",
  offlineRemoveCopy: "Remove offline copy",
  offlineDownloading: "Downloading for offline use",
  offlineDownloadFailed: "Couldn't save for offline use. Try again",
  offlineAvailable: "Available offline",
  offlinePendingSync: workspaceLabels.sync.pending,
  toastSynced: workspaceLabels.sync.changesSynced,
  noticeBarLabel: workspaceLabels.noticeBarLabel,
  /** Retry fixes temporary failures; a 403/404 row counts until it is resolved. */
  syncFailedNotice: `${workspaceLabels.sync.failedNotice} Changes the server rejected stay listed.`,
  retrySync: "Retry sync",
  accessTitle: "Access",
  accessScopesTitle: "Scopes",
  accessRevokeAllPublic: "Revoke all public links",
  accessManageShare: "Manage share",
  accessSearchPlaceholder: "Search people and Teams…",
  accessFilterAll: "All",
  accessFilterExternal: "External",
  accessFilterPublic: "Public links",
  accessFilterGroups: "Teams",
  accessVia: "via",
  accessViaTeam: (name: string) => `Team: ${name}`,
  accessExternalBadge: "External",
  accessExpiredBadge: "Expired",
  accessPendingBadge: "Pending",
  accessPublicLink: "Public link",
  accessPersonDrawerTitle: "Access for",
  accessNoGrants: "No grants match your filters.",
  accessLoading: "Loading access…",
  accessRevokeSuccess: "Public links revoked",
  sharedIndicator: "Shared",
  publicShareIndicator: "Public link",
  teamShareIndicator: "Shared with Team",
  /** Location column for items received via Shared with me. */
  sharedBy: (username: string) => `Shared by ${username}`,
} as const;

/** Writable labels bag — string fields widen so products (Docs) can SST-override. */
export type DriveUILabels = {
  [K in keyof typeof driveLabels]: (typeof driveLabels)[K] extends string
    ? string
    : (typeof driveLabels)[K];
};

/** "1 file", "3 files". */
export function fileCount(count: number): string {
  return `${count} ${FILE_PLURAL.select(count) === "one" ? "file" : "files"}`;
}

const FILE_PLURAL = new Intl.PluralRules("en");

/**
 * Status of a placeholder from its cached row alone: "Waiting to upload",
 * "Uploading", or "Upload failed · <reason>". The live queue adds more detail
 * (see `driveUploadRowState`).
 */
export function driveUploadStatusText(upload: NonNullable<DriveFile["upload"]>): string {
  if (upload.status === "queued") return driveLabels.uploadState.waiting;
  if (upload.status === "uploading") return driveLabels.uploadState.uploading;
  if (!upload.reason) return driveLabels.uploadState.failed;
  return `${driveLabels.uploadState.failed} · ${driveLabels.uploadFailedReason[upload.reason]}`;
}
