import type { MailSearchScope } from "@/mail-core/src/mail-search";
import {
  workspaceDestructiveDialogLabels,
  type WorkspaceDestructiveDialogLabels,
} from "@/lib/workspace/destructive-dialog";
import { mergeWorkspaceLabels, workspaceLabels } from "@/lib/workspace/workspace-labels";
import type { MailMailboxRole } from "@/lib/models/mail-types";
import type { MailSnoozeId } from "@/mail-core/src/mail-snooze";

export type MailUILabels = WorkspaceDestructiveDialogLabels & {
  // Sidebar and views
  appName: string;
  compose: string;
  composeMenu: string;
  newFolderMenu: string;
  newFolderTitle: string;
  newFolderName: string;
  newFolderAccount: string;
  newFolderCreate: string;
  newFolderCancel: string;
  sectionTags: string;
  /** Sidebar title of your own mailbox; Team mailboxes are titled by their Team. */
  sectionPersonal: string;
  viewAllInboxes: string;
  viewStarred: string;
  viewSnoozed: string;
  viewUnread: string;
  viewAllDrafts: string;
  viewAllSent: string;
  viewAllArchive: string;
  viewAllSpam: string;
  viewAllTrash: string;
  mailboxNames: Record<MailMailboxRole, string>;
  teamInbox: string;
  // List
  searchPlaceholder: string;
  searchHint: string;
  /** Name of the scope select at the search field's end. */
  searchScope: string;
  /** Each scope's name in the select. */
  searchScopes: Record<MailSearchScope, string>;
  /** The field's placeholder per scope ("all" is `searchPlaceholder`). */
  searchScopePlaceholders: Record<Exclude<MailSearchScope, "all">, string>;
  listItems: (count: number) => string;
  listSelected: (count: number) => string;
  listLoading: string;
  emptyList: string;
  emptySearch: string;
  emptyFiltered: string;
  unreadOnly: string;
  filterMail: string;
  filterShow: string;
  filterStarred: string;
  filterAttachments: string;
  filterGroup: string;
  groupConversations: string;
  groupMessages: string;
  refreshList: string;
  meLabel: string;
  draftPrefix: string;
  noSubject: string;
  messageCount: (count: number) => string;
  hasAttachment: string;
  unread: string;
  // Thread actions
  archive: string;
  moveToInbox: string;
  delete: string;
  deleteForever: string;
  markSpam: string;
  notSpam: string;
  markRead: string;
  markUnread: string;
  star: string;
  unstar: string;
  snooze: string;
  snoozeUntil: string;
  snoozePresets: Record<MailSnoozeId, string>;
  snoozePick: string;
  /** The Snooze menu item that ends a snooze (an action, not the toast). */
  snoozeRemove: string;
  tags: string;
  newTag: string;
  newTagPlaceholder: string;
  newTagHint: string;
  addTag: string;
  moveTo: string;
  moveToEllipsis: string;
  moveDialogTitle: (count: number) => string;
  moveDialogDescription: string;
  moveDialogConfirm: (mailbox: string) => string;
  moveLocation: string;
  moveColumnName: string;
  moveNewFolder: string;
  moveNewFolderName: string;
  moveNewFolderDefault: string;
  moveEmptyFolder: string;
  moveNoNewFolderHere: string;
  moveCurrentLocation: string;
  folderNameExists: (name: string) => string;
  folderNameInvalid: string;
  folderCreateFailed: string;
  openFolder: (name: string) => string;
  moreActions: string;
  // Toasts
  toastArchived: (count: number) => string;
  toastMovedToInbox: (count: number) => string;
  toastDeleted: (count: number) => string;
  toastSpam: (count: number) => string;
  toastNotSpam: (count: number) => string;
  toastRead: (count: number) => string;
  toastUnread: (count: number) => string;
  toastStarred: string;
  toastUnstarred: string;
  toastSnoozed: (until: string) => string;
  toastSnoozeRemoved: string;
  toastTagsChanged: string;
  toastMoved: (mailbox: string) => string;
  toastUndone: string;
  toastDraftSaved: string;
  /** Save as draft closed the composer. */
  toastSavedToDrafts: string;
  toastDiscarded: string;
  toastSent: string;
  toastScheduled: (when: string) => string;
  toastSendFailed: string;
  undoSend: string;
  // Multi selection
  selectionTitle: (count: number) => string;
  selectionLabel: string;
  selectionDone: string;
  // Detail
  emptyDetail: string;
  noSelection: string;
  reply: string;
  replyAll: string;
  forward: string;
  to: string;
  cc: string;
  bcc: string;
  from: string;
  date: string;
  subject: string;
  showDetails: string;
  /** The earlier conversation a message quotes, folded under it. */
  showHistory: string;
  hideHistory: string;
  hideDetails: string;
  draftBadge: string;
  editDraft: string;
  attachments: (count: number) => string;
  htmlBodyTitle: string;
  remoteImagesBlocked: string;
  /** The menu beside Load images (its other choice: Always from this sender). */
  remoteImagesOptions: string;
  loadRemoteImages: string;
  alwaysFromSender: string;
  alwaysFromSenderOffline: string;
  /** Above the preview of a message whose body is not on this device, while offline. */
  bodyNeedsConnection: string;
  alwaysFromSenderFailed: string;
  download: string;
  downloadAll: string;
  /** The menu beside a file's Download (Save to Drive). */
  attachmentMore: (name: string) => string;
  attachmentsMore: string;
  saveToDrive: string;
  saveToDrivePick: string;
  saveAllToDrive: string;
  saveAllToDrivePick: string;
  /** Shown under the Drive items while there is no connection. */
  saveToDriveNeedsConnection: string;
  savedToDrive: (name: string) => string;
  savedManyToDrive: (count: number) => string;
  openInDrive: string;
  openInDriveFailed: string;
  saveToDriveFull: string;
  saveToDriveOffline: string;
  saveToDriveTooLarge: string;
  /** A folder outside the mailbox owner's Drive (`driveName`). */
  saveToDriveWrongDrive: (driveName: string) => string;
  saveToDriveFailed: string;
  saveToDrivePickTitle: string;
  saveToDrivePickDescription: (driveName: string) => string;
  saveToDrivePickConfirm: string;
  /** The personal Drive's name in the folder picker. */
  saveToDrivePersonal: string;
  // Compose
  composeTitle: string;
  composeReplyTitle: string;
  composeForwardTitle: string;
  composeFrom: string;
  composeSignature: string;
  composeNoSignature: string;
  composeToPlaceholder: string;
  composeAddRecipient: string;
  composeRemoveRecipient: (who: string) => string;
  composeShowCc: string;
  composeShowBcc: string;
  composeSubjectPlaceholder: string;
  composeBodyPlaceholder: string;
  /** Accessible name of the rich-text body. */
  composeBodyLabel: string;
  composeAttach: string;
  composeRemoveAttachment: (name: string) => string;
  composeSend: string;
  composeSendLater: string;
  /** The menu beside Send: Save as draft and Send later. */
  composeSendOptions: string;
  composeSendLaterPick: string;
  composeSaveDraft: string;
  composeDiscard: string;
  composeDraftSaved: string;
  composeSaving: string;
  /** The draft could not be kept: the compose window stays open with what was written. */
  composeNotSaved: string;
  composeSaveFailed: string;
  composeMissingRecipient: string;
  composeInvalidRecipient: string;
  composeDiscardTitle: string;
  composeDiscardDescription: string;
  composeSubjectEmptyTitle: string;
  composeSubjectEmptyDescription: string;
  composeSendAnyway: string;
  // Quoted text
  quoteHeader: (who: string, date: string) => string;
  forwardedHeader: string;
  quoteFrom: string;
  quoteDate: string;
  quoteSubject: string;
  quoteTo: string;
  // Delete confirmation (Trash)
  deleteForeverTitle: (count: number) => string;
  deleteForeverTarget: (count: number) => string;
  emptyTrash: string;
};

const mailboxNames: Record<MailMailboxRole, string> = {
  inbox: "Inbox",
  drafts: "Drafts",
  sent: "Sent",
  archive: "Archive",
  spam: "Spam",
  trash: "Trash",
};

const plural = (count: number, one: string, many: string) => (count === 1 ? one : many);

export const defaultMailLabels: MailUILabels = {
  ...workspaceDestructiveDialogLabels,
  appName: "Mail",
  compose: "New email",
  composeMenu: "More ways to compose",
  newFolderMenu: "New folder…",
  newFolderTitle: "New folder",
  newFolderName: "Name",
  newFolderAccount: "Mailbox",
  newFolderCreate: "Create",
  newFolderCancel: "Cancel",
  sectionTags: "Tags",
  sectionPersonal: "Personal",
  viewAllInboxes: "All inboxes",
  viewStarred: "Starred",
  viewSnoozed: "Snoozed",
  viewUnread: "Unread",
  viewAllDrafts: "All drafts",
  viewAllSent: "All sent",
  viewAllArchive: "All archived",
  viewAllSpam: "All spam",
  viewAllTrash: "All trash",
  mailboxNames,
  teamInbox: "Team inbox",
  searchPlaceholder: "Search mail",
  searchHint: "Try from:, subject:, tag:, is:unread, has:attachment",
  searchScope: "Search in",
  searchScopes: { all: "All", from: "From", to: "To", subject: "Subject", body: "Body" },
  searchScopePlaceholders: {
    from: "Search senders",
    to: "Search recipients",
    subject: "Search subjects",
    body: "Search message text",
  },
  listItems: (count) => `${count} ${plural(count, "conversation", "conversations")}`,
  listSelected: (count) => `${count} selected`,
  listLoading: "Loading mail",
  emptyList: "Nothing here",
  emptySearch: "No conversations match this search",
  emptyFiltered: "Nothing matches the filter",
  unreadOnly: "Unread",
  filterMail: "Filter mail",
  filterShow: "Show",
  filterStarred: "Starred",
  filterAttachments: "With attachments",
  filterGroup: "List",
  groupConversations: "Conversations",
  groupMessages: "Single messages",
  refreshList: "Check for new mail",
  meLabel: "me",
  draftPrefix: "Draft",
  noSubject: "(no subject)",
  messageCount: (count) => `${count} messages`,
  hasAttachment: "Has attachment",
  unread: "Unread",
  archive: "Archive",
  moveToInbox: "Move to Inbox",
  delete: "Delete",
  deleteForever: "Delete forever",
  markSpam: "Report spam",
  notSpam: "Not spam",
  markRead: "Mark as read",
  markUnread: "Mark as unread",
  star: "Star",
  unstar: "Remove star",
  snooze: "Snooze",
  snoozeUntil: "Snooze until",
  snoozePresets: {
    "later-today": "Later today",
    tomorrow: "Tomorrow",
    weekend: "This weekend",
    "next-week": "Next week",
  },
  snoozePick: "Pick date and time",
  snoozeRemove: "Remove snooze",
  tags: "Tags",
  newTag: "New tag",
  newTagPlaceholder: "newsletters",
  newTagHint: "Lowercase letters a-z and hyphens.",
  addTag: "Add tag",
  moveTo: "Move to",
  moveToEllipsis: "Move to…",
  moveDialogTitle: (count) =>
    count === 1 ? "Move this conversation" : `Move ${count} conversations`,
  moveDialogDescription: "Choose a folder in the same account, or make a new one.",
  moveDialogConfirm: (mailbox) => `Move to ${mailbox}`,
  moveLocation: "Location",
  moveColumnName: "Name",
  moveNewFolder: "New folder",
  moveNewFolderName: "Folder name",
  moveNewFolderDefault: "New folder",
  moveEmptyFolder: "No folders in here",
  moveNoNewFolderHere: "Folders cannot be made in here.",
  moveCurrentLocation: "Where it is now",
  folderNameExists: (name) => `A folder named “${name}” is already here.`,
  folderNameInvalid: "A folder name cannot contain a slash.",
  folderCreateFailed: "The folder could not be made. Please try again.",
  openFolder: (name) => `Open ${name}`,
  moreActions: "More actions",
  toastArchived: (count) => `${plural(count, "Conversation", `${count} conversations`)} archived`,
  toastMovedToInbox: (count) =>
    `${plural(count, "Conversation", `${count} conversations`)} moved to Inbox`,
  toastDeleted: (count) => `${plural(count, "Conversation", `${count} conversations`)} deleted`,
  toastSpam: (count) => `${plural(count, "Conversation", `${count} conversations`)} marked as spam`,
  toastNotSpam: (count) =>
    `${plural(count, "Conversation", `${count} conversations`)} moved out of Spam`,
  toastRead: (count) => `${plural(count, "Conversation", `${count} conversations`)} marked as read`,
  toastUnread: (count) =>
    `${plural(count, "Conversation", `${count} conversations`)} marked as unread`,
  toastStarred: "Starred",
  toastUnstarred: "Star removed",
  toastSnoozed: (until) => `Snoozed until ${until}`,
  toastSnoozeRemoved: "Snooze removed",
  toastTagsChanged: "Tags updated",
  toastMoved: (mailbox) => `Moved to ${mailbox}`,
  toastUndone: "Undone",
  toastDraftSaved: "Draft saved",
  toastSavedToDrafts: "Saved to Drafts",
  toastDiscarded: "Draft discarded",
  toastSent: "Message sent",
  toastScheduled: (when) => `Scheduled for ${when}`,
  toastSendFailed: "The message could not be sent. It is saved as a draft.",
  undoSend: "Undo",
  selectionTitle: (count) => `${count} conversations selected`,
  selectionLabel: "Multiple selection",
  selectionDone: workspaceLabels.dialog.done,
  emptyDetail: "Select a conversation to read it",
  noSelection: "No conversation selected",
  reply: "Reply",
  replyAll: "Reply all",
  forward: "Forward",
  to: "To",
  cc: "Cc",
  bcc: "Bcc",
  from: "From",
  date: "Date",
  subject: "Subject",
  showDetails: "Show details",
  showHistory: "Show history",
  hideHistory: "Hide history",
  hideDetails: "Hide details",
  draftBadge: "Draft",
  editDraft: "Edit draft",
  attachments: (count) => `${count} ${plural(count, "attachment", "attachments")}`,
  download: "Download",
  downloadAll: "Download all",
  attachmentMore: (name) => `More for ${name}`,
  attachmentsMore: "More for all attachments",
  saveToDrive: "Save to Drive",
  saveToDrivePick: "Save as…",
  saveAllToDrive: "Save all to Drive",
  saveAllToDrivePick: "Save all as…",
  saveToDriveNeedsConnection: "Needs a connection",
  savedToDrive: (name) => `Saved to Drive: ${name}`,
  savedManyToDrive: (count) => `Saved ${count} files to Drive`,
  openInDrive: "Open in Drive",
  openInDriveFailed: "Could not open Drive",
  saveToDriveFull: "Drive is full",
  saveToDriveOffline: "You're offline; try again when connected",
  saveToDriveTooLarge: "This file is too large for Drive",
  saveToDriveWrongDrive: (driveName) => `This mailbox saves only into ${driveName}`,
  saveToDriveFailed: "Could not save to Drive",
  saveToDrivePickTitle: "Save to Drive",
  saveToDrivePickDescription: (driveName) => `Choose a folder in ${driveName}.`,
  saveToDrivePickConfirm: "Save here",
  saveToDrivePersonal: "Personal",
  htmlBodyTitle: "Message content",
  remoteImagesBlocked: "Images are hidden",
  remoteImagesOptions: "More ways to load images",
  loadRemoteImages: "Load images",
  alwaysFromSender: "Always from this sender",
  alwaysFromSenderOffline: "Always from this sender needs a connection.",
  bodyNeedsConnection:
    "Only the start of this message is on this device. The rest loads when you're back online.",
  alwaysFromSenderFailed: "Could not save this sender. Images load for this message only.",
  composeTitle: "New email",
  composeReplyTitle: "Reply",
  composeForwardTitle: "Forward",
  composeFrom: "From",
  composeSignature: "Signature",
  composeNoSignature: "No signature",
  composeToPlaceholder: "Add people",
  composeAddRecipient: "Add recipient",
  composeRemoveRecipient: (who) => `Remove ${who}`,
  composeShowCc: "Cc",
  composeShowBcc: "Bcc",
  composeSubjectPlaceholder: "Subject",
  composeBodyPlaceholder: "Write your message",
  composeBodyLabel: "Message",
  composeAttach: "Attach files",
  composeRemoveAttachment: (name) => `Remove ${name}`,
  composeSend: "Send",
  composeSendLater: "Send later",
  composeSendOptions: "More send options",
  composeSendLaterPick: "Pick date and time",
  composeSaveDraft: "Save as draft",
  composeDiscard: "Discard draft",
  composeDraftSaved: "Draft saved",
  composeSaving: "Saving",
  composeNotSaved: "Not saved",
  composeSaveFailed: "This draft could not be saved. Keep the window open and try again.",
  composeMissingRecipient: "Add at least one recipient.",
  composeInvalidRecipient: "That is not a valid email address.",
  composeDiscardTitle: "Discard this draft?",
  composeDiscardDescription: "The message is deleted and cannot be restored.",
  composeSubjectEmptyTitle: "Send without a subject?",
  composeSubjectEmptyDescription: "This message has no subject.",
  composeSendAnyway: "Send anyway",
  quoteHeader: (who, date) => `On ${date}, ${who} wrote:`,
  forwardedHeader: "---------- Forwarded message ----------",
  quoteFrom: "From",
  quoteDate: "Date",
  quoteSubject: "Subject",
  quoteTo: "To",
  deleteForeverTitle: (count) =>
    `Delete ${plural(count, "this conversation", "these conversations")} forever?`,
  deleteForeverTarget: (count) => plural(count, "this conversation", `${count} conversations`),
  emptyTrash: "Empty Trash",
};

export function mergeMailLabels(overrides?: Partial<MailUILabels>): MailUILabels {
  return mergeWorkspaceLabels(defaultMailLabels, overrides);
}
