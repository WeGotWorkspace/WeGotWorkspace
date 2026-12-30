import type { JmapId, QueryResponse } from "../core/types.js";

/** `comment` and `suggestion` start a thread (`suggestion` only on a Docs file); `reply` answers one. */
export type JmapThreadEntryKind = "comment" | "suggestion" | "reply" | "activity";

/**
 * One `ThreadEntry` (#3224, `urn:wgw:jmap:threads`): an entry of any subject's thread. A Docs
 * file's thread is its root entry (kind `comment` or `suggestion`) plus one `reply` entry per
 * reply. The Docs-only properties (resolved … anchorOccurrence) are set on a Docs root and null
 * everywhere else.
 */
export type JmapThreadEntry = {
  id: JmapId;
  /** `file` for a Docs or Sheets file, `task`, … */
  subjectType: string;
  /** A Docs file: its Drive virtual path. A task: its id. */
  subjectId: string;
  kind: JmapThreadEntryKind;
  /** The root of a reply. */
  parentId: JmapId | null;
  author: { username: string; displayName: string };
  /** Null for activity entries and deleted entries. */
  body: string | null;
  mentions: { id: string; displayName: string }[];
  reactions: { emoji: string; authors: string[] }[];
  createdAt: string;
  editedAt: string | null;
  deletedAt: string | null;
  activity: Record<string, unknown> | null;
  resolved: boolean | null;
  archived: boolean | null;
  changeId: string | null;
  anchorText: string | null;
  anchorFrom: number | null;
  anchorTo: number | null;
  anchorOccurrence: number | null;
};

/** One subject's thread; `rootId` narrows it to one root and its replies. */
export type JmapThreadEntryFilter = {
  subjectType: string;
  subjectId: string;
  rootId?: JmapId;
};

/** ThreadEntry/query answer; `canPost` (WGW extension) says whether the caller may comment. */
export type JmapThreadEntryQueryResponse = QueryResponse & { canPost: boolean };

/** ThreadEntry/set create: subject, body and the properties of the subject's kind. */
export type JmapThreadEntryCreate = {
  subjectType: string;
  subjectId: string;
  body: string;
  parentId?: JmapId | null;
  /** Shared subjects. */
  mentions?: { id: string }[];
  scopeId?: string | null;
  /** Docs files. */
  kind?: "comment" | "suggestion";
  changeId?: string;
  anchorText?: string;
  anchorFrom?: number;
  anchorTo?: number;
  anchorOccurrence?: number;
};

/** ThreadEntry/set update: a body, a reaction toggle, or a Docs root's state and anchor. */
export type JmapThreadEntryUpdate = {
  body?: string;
  toggleReaction?: string;
  resolved?: boolean;
  archived?: boolean;
  changeId?: string;
  anchorText?: string;
  anchorFrom?: number;
  anchorTo?: number;
};
