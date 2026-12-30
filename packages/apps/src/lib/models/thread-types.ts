import { ApiError } from "@/lib/api/api-error";

/** Mentioned principal: username and display name. */
export type ThreadEntryMention = { id: string; displayName: string };

/**
 * One entry of a shared thread (#2173): a comment, a reply or a server-written activity entry.
 * The JMAP `ThreadEntry` (#3224) without its subject and Docs-only properties.
 */
export type ThreadEntry = {
  /** ULID: the client's id, or a fresh one when that id was taken. */
  id: string;
  kind: "comment" | "reply" | "activity";
  /** The root comment of a reply. */
  parentId: string | null;
  /** `displayName` is the current one; the username when the account is gone. */
  author: { username: string; displayName: string };
  /** Null for activity entries and deleted entries. */
  body: string | null;
  mentions: ThreadEntryMention[];
  /** `authors`: usernames that added this emoji. */
  reactions: { emoji: string; authors: string[] }[];
  /** Server arrival time, UTC. */
  createdAt: string;
  editedAt: string | null;
  deletedAt: string | null;
  /** For activity entries: {field, from, to} or {field, added, removed}. Rendered by the client. */
  activity: { [key: string]: unknown } | null;
};

export type ThreadPage = {
  list: ThreadEntry[];
  nextCursor: string | null;
  state: string;
  canPost: boolean;
};

/** What changed in a thread since `oldState`: entry ids created or changed, and removed. */
export type ThreadChanges = {
  oldState: string;
  newState: string;
  changed: string[];
  removed: string[];
  hasMoreChanges: boolean;
};

export type ThreadPost = {
  /** Client ULID: retrying the same id is a no-op on the server. */
  id: string;
  body: string;
  parentId?: string | null;
  /** The scope the author saw the subject in; a stale one answers 409 `subject_moved`. */
  scopeId?: string | null;
  mentions?: { id: string }[];
};

/** The thing a thread is about, as the server addresses it. */
export type ThreadSubjectRef = { type: string; id: string };

/**
 * The thread API, live or in memory (mock mode, stories, tests). Errors carry
 * the HTTP status and the API `code` ({@link ThreadRequestError}).
 */
export type ThreadClient = {
  list: (
    subject: ThreadSubjectRef,
    cursor?: string | null,
    signal?: AbortSignal,
  ) => Promise<ThreadPage>;
  post: (subject: ThreadSubjectRef, post: ThreadPost) => Promise<ThreadEntry>;
  edit: (subject: ThreadSubjectRef, entryId: string, body: string) => Promise<ThreadEntry>;
  remove: (subject: ThreadSubjectRef, entryId: string) => Promise<ThreadEntry>;
  react: (subject: ThreadSubjectRef, entryId: string, emoji: string) => Promise<ThreadEntry>;
  changes: (
    subject: ThreadSubjectRef,
    since: string,
    signal?: AbortSignal,
  ) => Promise<ThreadChanges>;
};

/** A failed thread request: the HTTP status and API `code` the REST thread routes answered. */
export class ThreadRequestError extends ApiError {
  constructor(message: string, status: number, code?: string, detail?: string) {
    super(message, status, code, detail);
    this.name = "ThreadRequestError";
  }
}

/** Someone who can be mentioned: in the subject's audience. */
export type ThreadPerson = { id: string; displayName: string };

/**
 * What an app hands the shared panel (#2173 spec, UI). The panel knows
 * nothing about tasks; the task adapter lives in tasks-core.
 */
export type ThreadSubjectAdapter = {
  subject: ThreadSubjectRef;
  /** The scope as the user sees it now (for a task, its list id), sent with each post. */
  scopeId: string | null;
  /** The app's own view of write access. The server's `canPost` wins when it says no. */
  canPost: boolean;
  /** People in the audience, for mentions and names. */
  people: readonly ThreadPerson[];
  /** The signed-in user: the author of what this tab posts. */
  me: ThreadPerson;
};
