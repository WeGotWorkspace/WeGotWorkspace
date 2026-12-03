/**
 * Mail model, shaped like JMAP (RFC 8621): an account owns mailboxes, a thread
 * holds emails, and read / starred state map to the `$seen` and `$flagged`
 * keywords. The UI works on this shape only; a JMAP source maps to it later.
 */
import type { Awareness } from "y-protocols/awareness";
import type * as Y from "yjs";
import type { WorkspaceSession } from "@/lib/workspace/workspace-session";

export type MailMailboxRole = "inbox" | "drafts" | "sent" | "archive" | "spam" | "trash";

/** A personal account, or the shared inbox of a Team. */
export type MailAccount = {
  id: string;
  name: string;
  address: string;
  kind: "personal" | "team";
  /** Dot colour in the sidebar. */
  color: string;
};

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

export type MailMessage = {
  id: string;
  from: MailAddress;
  to: MailAddress[];
  cc: MailAddress[];
  /** ISO timestamp. */
  date: string;
  /** One entry per paragraph; blank entries are not stored. */
  body: string[];
  attachments: MailAttachment[];
  /** The HTML part, as sent. Untrusted: it is only ever shown in a sandboxed frame. */
  html?: string;
  unread: boolean;
  /** A message the user is still writing. */
  draft?: boolean;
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
  body: string;
  attachments: MailAttachment[];
  /** Set when this answers an open thread. */
  threadId?: string;
  /** ISO timestamp for Send later; absent sends now. */
  sendAt?: string;
};

/**
 * A live room for one draft: the subject and the text are `Y.Text`s (`note-title`, `plain-body`,
 * the text-fields shape Tasks uses) and the carets travel in awareness. The mock keeps it in
 * memory; a real backend joins the collab server with `useDocsCollab`.
 */
export type MailDraftRoom = {
  ydoc: Y.Doc;
  awareness: Awareness;
  user: { name: string; color: string };
  /** Leaves the room. */
  destroy: () => void;
};

/** What a draft room starts from. `draftThreadId` is set when a stored draft is reopened. */
export type MailDraftRoomRequest = {
  accountId: string;
  draftThreadId: string | null;
  subject: string;
  body: string;
};

/** Backend writes. Every member is optional so panes render without a backend. */
export type MailAPIOperations = {
  /** Opens the live room of a draft in a Team mailbox; null keeps the draft private to this tab. */
  /** Makes a folder; resolves with the stored one (the id the server gave it). */
  createMailbox?: (input: {
    accountId: string;
    parentId: string | null;
    name: string;
  }) => Promise<MailMailbox>;
  openDraftRoom?: (request: MailDraftRoomRequest) => MailDraftRoom | null;
  updateThreads?: (ids: string[], patch: MailThreadPatch) => Promise<void>;
  deleteThreads?: (ids: string[]) => Promise<void>;
  sendMessage?: (input: MailSendInput) => Promise<void>;
  saveDraft?: (input: MailSendInput) => Promise<void>;
};
