import { driveLabels } from "@/drive-core/src/drive-labels";
import { driveInboundLabels } from "@/lib/offline/drive/drive-inbound-labels";
import { filesBrowserSidebarLabels } from "@/drive-core/src/files-browser-sidebar";
import { docsPageSetupLabels } from "@/lib/docs-page-setup-labels";
import { docsCollabLabels } from "@/text-editor-core/docs-collab/docs-collab-labels";
import { mergeWorkspaceLabels, workspaceLabels } from "@/lib/workspace/workspace-labels";

export const docsLabels = {
  toastSaved: "Document saved",
  toastSynced: workspaceLabels.sync.changesSynced,
  emptyTitle: "No document open",
  emptyDescription: "Open a Markdown file from Drive to start editing.",
  /** Accessible name of the document editing surface. */
  editor: "Document",
  homeTitle: "Documents",
  homeSearchPlaceholder: "Search documents...",
  homeEmpty: "No documents yet",
  homeSharedEmpty: "No shared documents yet.",
  homeRecentEmpty: "No recent documents yet.",
  homeStarredEmpty: "No starred documents yet.",
  homeTrashEmpty: "Trash is empty.",
  homeLoading: "Loading documents…",
  homeLoadingMore: filesBrowserSidebarLabels.loadingMore,
  homeLoadError: "Could not load documents.",
  homeNotAvailableOffline: "This document is not available offline.",
  /** A view offline before this device ever synced the file tree (#2063 C4). */
  homeNotSyncedOffline: driveLabels.notAvailableOffline,
  homeNotSyncedOfflineHint: "Open Docs once while you're online. After that it works offline too.",
  /** Drive SST — single source (`driveLabels`). */
  offlineAvailable: driveLabels.offlineAvailable,
  syncingOffline: "Syncing offline",
  offlinePendingSync: driveLabels.offlinePendingSync,
  noticeBarLabel: workspaceLabels.noticeBarLabel,
  syncFailedNotice: driveLabels.syncFailedNotice,
  retrySync: "Retry sync",
  conflictTitle: "Document conflict",
  conflictDescription: (title: string) =>
    `"${title}" changed on the server while you were offline. Keep your version or use the server copy?`,
  conflictKeepMine: workspaceLabels.sync.keepMine,
  conflictUseServer: "Use server",
  documentGoneTitle: "This document is no longer available",
  documentGoneDescription:
    "It was deleted, or you no longer have access to it. Your local copy is still here.",
  documentGoneKeep: "Keep local copy",
  documentGoneClose: "Dismiss",
  /** `/docs?id=` while the id is turned into a path (#1751). */
  documentOpening: "Opening document…",
  documentNotFoundTitle: "This document could not be found",
  documentNotFoundDescription:
    "It may have been deleted or moved to the trash, or you no longer have access.",
  documentNotFoundOffline: "This document is not available offline. Connect to open it.",
  documentNotFoundRetry: "Try again",
  documentNotFoundBack: "Go to Docs",
  accessLostTitle: "Access lost",
  accessLostMessage:
    "You no longer have access to this document. Your local copy is still on this device.",
  keptUnsavedDocumentTitle: driveInboundLabels.keptUnsavedDocumentTitle,
  keptUnsavedDocumentMessage: driveInboundLabels.keptUnsavedDocumentMessage,
  /** The conflict dialog's labels when the file changed outside the app (#1349). */
  externalWriteDialog: {
    conflictTitle: "Changed outside the app",
    conflictDescription: (title: string) =>
      `"${title}" was changed outside the app, and you also have unsaved changes. Nothing has been overwritten.`,
    conflictKeepMine: "Keep my edits",
    conflictUseServer: "Use the outside version",
  },
  homeLocationColumn: "Location",
  homeNewDocument: driveLabels.newMarkdown,
  homeNewDocumentMenu: workspaceLabels.list.moreCreateOptions,
  homeCreateError: "Could not create a new document.",
  /** Primary home — SST with Drive (`filesBrowserSidebarLabels`; Drive uses "All Files"). */
  homeAllDocs: filesBrowserSidebarLabels.homeDocs,
  homeSharedWithMe: driveLabels.sidebarSharedWithMe,
  homeRecent: driveLabels.sidebarRecent,
  homeStarred: driveLabels.sidebarStarred,
  homeTrash: driveLabels.sidebarTrash,
  /** Location column for docs shared with the current user. */
  homeSharedBy: driveLabels.sharedBy,
  /** Same two sidebar sections as Drive: Team Drives and Project Folders. */
  homeDrivesSection: driveLabels.sidebarSharedDrives,
  homeTypeFilter: driveLabels.fileTypeFilter,
  homeTypeFilterHeading: driveLabels.fileTypeFilterHeading,
  /** Only what this app opens. */
  homeTypeFilterOwn: "Documents",
  /** Other files too, greyed, for the shape of the folder. */
  homeTypeFilterAll: "All files",
  homeProjectsSection: driveLabels.sidebarProjects,
  /** Sidebar section listing the tags in use (#2402). */
  homeTagsSection: driveLabels.sidebarTags,
  /** Personal-drive display label (SST). Drive UI path key remains `"My Drive"`. */
  homeMyDrive: filesBrowserSidebarLabels.personalDrive,
  /** Docs home confirm copy (Drive hardcodes a slightly different permanent-delete body). */
  homeDeletePermanentlyTitle: "Delete permanently?",
  homeDeletePermanentlyOne: "This will permanently delete 1 file.",
  homeDeletePermanentlyMany: (count: number) => `This will permanently delete ${count} files.`,
  homeDeletePermanentlyAction: workspaceLabels.dialog.delete,
  homeMoveToTrashTitle: "Move to Trash?",
  homeMoveToTrashOne: "This will move 1 file to Trash.",
  homeMoveToTrashMany: (count: number) => `This will move ${count} files to Trash.`,
  homeMoveToTrashAction: "Move to Trash",
  loadError: "Could not load this document.",
  saveError: "Could not save this document.",
  renameError: "Could not rename this document.",
  print: "Print",
  downloadMarkdown: "Download Markdown (.md)",
  downloadWord: "Download Word (.docx)",
  downloadFailed: "Could not download this document.",
  downloadImagesMissing: (count: number) =>
    count === 1
      ? "1 image could not be included in the download."
      : `${count} images could not be included in the download.`,
  ...docsPageSetupLabels,
  share: driveLabels.detailShare,
  inviteOthers: "Invite others",
  insertImageError: "Could not insert the image.",
  insertImageTitle: "Insert image",
  insertImageChooserDescription:
    "Upload an image from your computer, or pick one already in Drive.",
  insertImageUpload: "Upload",
  deleteImage: "Delete image",
  viewSource: "Edit source",
  /** Source toggle when the document cannot be edited (guest view). */
  viewSourceReadOnly: "View source",
  hideSource: "Hide source",
  /** Shown above a Doc opened through a share link; guests cannot save yet (#1713). */
  guestReadOnlyNotice:
    "Editing isn't available for guests yet. You can read and print this document.",
  rename: driveLabels.detailRename,
  /** Docs rename dialog copy (Drive uses generic "Rename item"). */
  renameDialogTitle: "Rename document",
  renameDialogDescription: "Change the name; the file extension cannot be edited.",
  renameAction: driveLabels.renameAction,
  cancel: driveLabels.cancel,
  pendingSync: "Unsaved changes",
  pendingSyncFailed: "Save failed — changes not on server",
  sidebarOutline: "Outline",
  sidebarBackToHome: "All Docs",
  outlineEmpty: "None",
  statsWords: (count: number) => `${count.toLocaleString()} words`,
  statsCharacters: (count: number) => `${count.toLocaleString()} characters`,
  statsPages: (count: number) => (count === 1 ? "1 page" : `${count.toLocaleString()} pages`),
  statsMenu: (current: string) => `${current}, choose what to count`,
  /** Clarification for the detail-footer last-edited chip (tooltip + aria-label; chip shows time only). */
  editedLabel: "Last edited",
  reviewSidebarTitle: "Review",
  reviewCloseSidebar: "Close review panel",
  reviewEmpty:
    "No comments or suggestions yet. Select text to comment, or switch to Suggest mode to track edits.",
  reviewEmptyResolved: "No resolved comments or suggestions yet.",
  suggestionsArchivedEmpty: "Resolved suggestion",
  /** Suggestion card author when the suggestion has no thread (older documents). */
  suggestionsUnknownAuthor: "Unknown author",
  reviewCountOne: "1 item",
  reviewCountMany: (count: number) => `${count} items`,
  reviewMarkerComment: "Open comment",
  reviewMarkerSuggestion: "Open suggestion",
  reviewToggleShow: "Show review",
  reviewToggleHide: "Hide review",
  /** Suggest-mode header toggle (Tasks “Show completed” state-button pattern). */
  /** The editing-mode menu: what the person is doing, and what each choice means. */
  editingModeChoice: "Editing",
  editingModeChoiceDescription: "Changes go straight into the document",
  suggestingModeChoice: "Suggesting",
  suggestingModeChoiceDescription: "Changes are proposed for review",
  sourceSwitch: "Source",
  editingModeAria: "Editing mode",
  toastSwitchedToEditMode: "Switched to Edit mode",
  toastSwitchedToSuggestMode: "Switched to Suggest mode",
  reviewFilterAria: "Review status",
  reviewTabOpen: "Open",
  reviewTabResolved: "Resolved",
  commentsSidebarTitle: "Comments",
  commentsCloseSidebar: "Close comments",
  commentsFilterLabel: "Comment status",
  commentsFilterOpen: "Open",
  commentsFilterResolved: "Resolved",
  commentsEmpty: "No comments yet. Select text and click Comment in the toolbar.",
  commentsCountOne: "1 open",
  commentsCountMany: (count: number) => `${count} open`,
  commentsComposePlaceholder: "Add a comment…",
  commentsAdd: "Comment",
  commentsToggleShow: "Show comments",
  commentsToggleHide: "Hide comments",
  commentsReplyPlaceholder: "Reply…",
  commentsReplyAction: "Post",
  commentsShowEarlierReplies: (count: number) =>
    count === 1 ? "Show 1 earlier reply" : `Show ${count} earlier replies`,
  commentsResolve: "Resolve thread",
  commentsDelete: "Delete thread",
  suggestionsSidebarTitle: "Suggestions",
  suggestionsCloseSidebar: "Close suggestions",
  suggestionsEmpty: "No suggestions yet. Switch to Suggest mode and edit the document.",
  suggestionsCountOne: "1 pending",
  suggestionsCountMany: (count: number) => `${count} pending`,
  suggestionsToggleShow: "Show suggestions",
  suggestionsToggleHide: "Hide suggestions",
  suggestionsAccept: "Accept suggestion",
  suggestionsReject: "Reject suggestion",
  suggestionsAcceptShort: "Accept",
  suggestionsRejectShort: "Reject",
  /**
   * The single real-time indicator. Deliberately free of transport vocabulary —
   * no "mesh", "signaling", "ICE", "peer" or "TURN" may appear here.
   * Who is here lives on the footer avatars. A landed save is a dot on the
   * last-edited tag, so neither becomes a sentence.
   */
  statusSaving: "Saving…",
  statusOffline: "Offline",
  /** Tooltip on `statusOffline`: the device promise lives here, not in the label. */
  statusOfflineHint: "Changes are kept on this device",
  /** Stands in for `statusSyncingViaServer` until an HTTP fallback exists. */
  statusChangesSyncWhenSaved: "Changes sync when saved",
  /** Transient phases, only ever shown after a 1.5 s hold (`statusConnecting` is in `docsCollabLabels`). */
  statusReconnecting: "Reconnecting…",
  statusRejoining: "Rejoining…",
  /** The collaborative editor's own strings (comment button, connecting, presence). */
  ...docsCollabLabels,
} as const;

export type DocsUILabels = typeof docsLabels;

export function mergeDocsLabels(overrides?: Partial<DocsUILabels>): DocsUILabels {
  return mergeWorkspaceLabels(docsLabels, overrides);
}
