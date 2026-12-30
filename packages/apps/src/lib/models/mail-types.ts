/**
 * Mail model, shaped like JMAP (RFC 8621): an account owns mailboxes, a thread
 * holds emails, and read / starred state map to the `$seen` and `$flagged`
 * keywords. The UI works on this shape only; a JMAP source maps to it later.
 */
import type { MailSignatures } from "@/lib/mail/mail-signatures";
import type { DriveAPIOperations } from "@/lib/files/drive-types";
import type { WorkspaceSession } from "@/lib/workspace/workspace-session";

export type MailMailboxRole = "inbox" | "drafts" | "sent" | "archive" | "spam" | "trash";

/**
 * One mailbox account (one JMAP account): the user's personal mailbox, or the mailbox of a
 * Team they belong to. A user has at most one personal mailbox and each Team at most one.
 */
export type MailAccount = {
  id: string;
  /** The person's name for the personal mailbox; the Team's name for a Team mailbox. */
  name: string;
  address: string;
  /** Dot colour in the sidebar. */
  color: string;
} & (
  { kind: "personal" } | { kind: "team"; /** The Team that owns this mailbox. */ teamId: string }
);

export type MailMailbox = {
  /** `<accountId>:<role>` for a system mailbox; any unique id for a folder you made. */
  id: string;
  accountId: string;
  /** Null for a folder of your own (a JMAP mailbox with no role). */
  role: MailMailboxRole | null;
  /** The name of a folder of your own; a system mailbox is named by its role. */
  name: string;
  /** The folder it sits in (JMAP `parentId`); null at the top. */
  parentId: string | null;
};

export type MailAddress = {
  name?: string;
  email: string;
};

export type MailAttachment = {
  id: string;
  name: string;
  sizeBytes: number;
  contentType: string;
};

/** A remote image of an HTML message and the image-proxy URL it loads through (#401). */
export type MailRemoteImage = {
  /** The URL as the sender wrote it (after entity decoding). */
  url: string;
  /** Where the image loads from instead: the server's proxy, signed for this user. */
  proxyUrl: string;
};

/** A part of a message its HTML shows by `cid:` (`<img src="cid:…">`). */
export type MailInlineImage = { cid: string; attachmentId: string };

export type MailMessage = {
  id: string;
  from: MailAddress;
  to: MailAddress[];
  cc: MailAddress[];
  /** Only a stored draft has them: the recipients nobody else sees. */
  bcc?: MailAddress[];
  /** ISO timestamp. */
  date: string;
  /** One entry per paragraph; blank entries are not stored. */
  body: string[];
  /**
   * The server's one-line preview, kept when the body loads: the list row shows it, so a row
   * reads the same before and after the message is opened.
   */
  preview?: string;
  attachments: MailAttachment[];
  /** The HTML part, as sent. Untrusted: it is only ever shown in a sandboxed frame. */
  html?: string;
  /** The remote images of `html` the server signed; anything not listed never loads. */
  remoteImages?: MailRemoteImage[];
  /** Images the HTML shows by `cid:` (parts of the message itself, not remote content). */
  inlineImages?: MailInlineImage[];
  unread: boolean;
  /** A message the user is still writing. */
  draft?: boolean;
  /** The body, files and HTML are not loaded yet: `body` is only the preview. */
  bodyPending?: boolean;
};

export type MailThread = {
  id: string;
  accountId: string;
  /** A {@link MailMailbox} id. */
  mailboxId: string;
  subject: string;
  /** Oldest first. */
  messages: MailMessage[];
  starred: boolean;
  /** Lowercase keywords (a-z and hyphen), like Notes and Drive tags. No colour, no stored entity. */
  tags: string[];
  /** ISO timestamp the thread comes back to the inbox; null when not snoozed. */
  snoozedUntil: string | null;
};

export type MailUIData = {
  accounts: MailAccount[];
  mailboxes: MailMailbox[];
  threads: MailThread[];
  /** People offered while typing a recipient. */
  contacts: MailAddress[];
};

export type MailAppBootstrap = {
  data: MailUIData;
  session: WorkspaceSession;
};

/** What a thread-level action changes. Only the set fields apply. */
export type MailThreadPatch = {
  mailboxId?: string;
  starred?: boolean;
  /** Marks every message read (`true`) or the latest one unread (`false`). */
  read?: boolean;
  tags?: string[];
  snoozedUntil?: string | null;
};

export type MailSendInput = {
  accountId: string;
  to: MailAddress[];
  cc: MailAddress[];
  bcc: MailAddress[];
  subject: string;
  /** The HTML part (from the shared rich-text editor). */
  html: string;
  /** The plain-text part; sent with the HTML as `multipart/alternative`. */
  text: string;
  attachments: MailAttachment[];
  /** Set when this answers an open thread. */
  threadId?: string;
  /** ISO timestamp for Send later; absent sends now. */
  sendAt?: string;
  /**
   * The local id of the draft being written. A backend replaces the draft it stored for this id
   * on the next save, and removes it once the message is sent.
   */
  draftId?: string;
};

/** Where a file of a message landed in Drive ({@link MailAPIOperations.saveAttachmentToDrive}). */
export type MailSavedToDrive = {
  /** The Drive file's FileNode id. */
  fileNodeId: string;
  /** The name Drive gave it (another one when the folder already had that name). */
  name: string;
  /** The folder's FileNode id. */
  parentId: string;
};

/**
 * Drive as Mail's "Save to Drive…" uses it (#401): the folder picker's listings, loaded only when
 * the picker opens, a folder's id by its path, and a way to show a saved file.
 */
export type MailDriveAccess = {
  loadOperations: () => Promise<DriveAPIOperations>;
  /** The FileNode id of the Drive folder at an API path (`/users/<name>/…`, `/groups/<slug>/…`). */
  folderId: (apiPath: string) => Promise<string>;
  /** Shows a saved file in Drive (its folder, in a new tab). Called inside the click. */
  openFile: (fileNodeId: string) => Promise<void>;
};

/** A send held while Undo is offered ({@link MailAPIOperations.holdMessage}). */
export type MailHeldSend = { release: () => Promise<void>; cancel: () => Promise<void> };

/** Backend writes. Every member is optional so panes render without a backend. */
export type MailAPIOperations = {
  /** Makes a folder; resolves with the stored one (the id the server gave it). */
  createMailbox?: (input: {
    accountId: string;
    parentId: string | null;
    name: string;
  }) => Promise<MailMailbox>;
  updateThreads?: (ids: string[], patch: MailThreadPatch) => Promise<void>;
  deleteThreads?: (ids: string[]) => Promise<void>;
  sendMessage?: (input: MailSendInput) => Promise<void>;
  /**
   * A send with Undo: stored on the device at once and held. `release` (Undo ended) sends it as
   * `sendMessage` does; `cancel` (Undo) removes it. A page closed in between leaves it to send
   * on the next load, never dropped.
   */
  holdMessage?: (input: MailSendInput) => MailHeldSend;
  saveDraft?: (input: MailSendInput) => Promise<void>;
  /**
   * The conversation with its message bodies, when the list only carries previews. Called when
   * a conversation opens; resolves null when it is gone.
   */
  loadThread?: (threadId: string) => Promise<MailThread | null>;
  /** Saves a file of a message to the device. */
  downloadAttachment?: (attachmentId: string) => Promise<void>;
  /** A `blob:` URL of an image a message shows by `cid:`; the caller revokes it. */
  inlineImageUrl?: (attachmentId: string) => Promise<string>;
  /**
   * Copies a file of a message into Drive, on the server (needs a connection). `folderId` is a
   * Drive folder's FileNode id in the mailbox owner's Drive; null is "Mail attachments" at the
   * top of that Drive. Rejects with a `MailError` (`overQuota`, `forbidden`, `offline`, …).
   */
  saveAttachmentToDrive?: (input: {
    attachmentId: string;
    folderId: string | null;
  }) => Promise<MailSavedToDrive>;
  /**
   * One more page of a folder's older mail (past what this device keeps), when the list is
   * scrolled to its end. Resolves false when there is nothing older or no connection.
   */
  loadOlder?: (mailboxId: string) => Promise<boolean>;
  /**
   * A search on the server, so it skips no mail: one request per mailbox (Email/query with the
   * parsed search, Trash and Spam left out). The found mail joins the list; resolves the ids of
   * the conversations it found. `cursor` null starts over, the page's cursor asks for more.
   */
  searchMail?: (
    query: MailServerSearch,
    cursor: MailSearchCursor | null,
  ) => Promise<MailSearchPage>;
  /**
   * Changes queued on this device that the server later refused for good, told once each.
   * Answers the unsubscribe.
   */
  subscribeNotices?: (listener: (notices: MailNotice[]) => void) => () => void;
  /** Senders whose remote images always load (shared with Settings → Mail). */
  imageSenders?: MailImageSenders;
  /** Your signatures, kept in your account (shared with Settings → Mail). */
  signatures?: MailSignatures;
};

/** A sender whose remote images always load ("Always from this sender"). */
export type MailImageSender = { id: string; address: string };

export type MailImageSendersState = {
  senders: readonly MailImageSender[];
  /** False until the list was read (from the device or the server) once. */
  loaded: boolean;
};

/**
 * The user's list of senders whose remote images always load (#401): one list across mailboxes,
 * read once per session and kept on the device. Add and remove need a connection; they show at
 * once and roll back when the server refuses.
 */
export type MailImageSenders = {
  getSnapshot: () => MailImageSendersState;
  subscribe: (listener: () => void) => () => void;
  /** Reads the list once per session; later calls do nothing. */
  ensureLoaded: () => void;
  add: (address: string) => Promise<void>;
  remove: (id: string) => Promise<void>;
};

/** What of a search the server can check (tags are this device's own). */
export type MailServerSearch = {
  terms: string[];
  from: string[];
  to: string[];
  subject: string[];
  isUnread: boolean;
  isStarred: boolean;
  hasAttachment: boolean;
};

/** Where each mailbox's results go on; a mailbox that has no more is left out. */
export type MailSearchCursor = Record<string, number>;

export type MailSearchPage = {
  threadIds: string[];
  /** Null when no mailbox has more. */
  cursor: MailSearchCursor | null;
  /** A mailbox's server could not search all of it, or did not answer. */
  incomplete: boolean;
  /** No connection: only mail on this device was searched. */
  offline: boolean;
};

/** A queued change the server refused for good (#401 outbox). */
export type MailNotice =
  | {
      kind: "notSent";
      subject: string;
      /** The message waits in Drafts; when false, `input` holds what was written. */
      savedAsDraft: boolean;
      input: MailSendInput | null;
    }
  | { kind: "notApplied"; count: number };
