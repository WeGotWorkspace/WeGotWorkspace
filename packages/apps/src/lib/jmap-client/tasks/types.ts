import type { JmapId } from "../core/types.js";

/** -07 §3.1 rights, as `myRights` and as each `shareWith` grant. */
export type JmapTaskListRights = {
  mayReadItems: boolean;
  mayWrite: boolean;
  mayUpdatePrivate: boolean;
  mayShare: boolean;
  mayDelete: boolean;
};

/**
 * A TaskList as the server sends it (draft-ietf-jmap-tasks-07 §3, #3170 spec
 * decision 4). The `wgw:` fields carry what the app needs and -07 lacks.
 */
export type JmapTaskList = {
  id: JmapId;
  name: string;
  description?: string | null;
  color?: string | null;
  sortOrder?: number;
  isSubscribed?: boolean;
  isVisible?: boolean;
  isDefault?: boolean;
  timeZone?: string | null;
  defaultAlertsWithTime?: unknown;
  defaultAlertsWithoutTime?: unknown;
  shareWith?: Record<string, JmapTaskListRights> | null;
  myRights?: Partial<JmapTaskListRights>;
  "wgw:role"?: string | null;
  "wgw:scope"?: string | null;
  "wgw:groupSlug"?: string | null;
  "wgw:projectId"?: string | null;
  "wgw:isSharee"?: boolean | null;
  /** Still sent by the server; spec decision 4 drops it, so the adapter only passes it through. */
  "wgw:mayRename"?: boolean;
  [key: string]: unknown;
};

/** -07 `progress`; `failed` is stored as cancelled (spec decision 3). */
export type JmapTaskProgress = "needs-action" | "in-process" | "completed" | "failed" | "cancelled";

/**
 * A Task as the server sends it (-07 §4, #3170 spec decision 3). Everything the
 * adapter does not rename passes through unchanged, so it is kept open.
 */
export type JmapTask = {
  "@type"?: "Task";
  id: JmapId;
  uid?: string | null;
  taskListIds: Record<JmapId, boolean>;
  progress?: JmapTaskProgress | null;
  percentComplete?: number | null;
  keywords?: Record<string, boolean> | null;
  useDefaultAlerts?: boolean;
  /** Read-only vendor etag (spec decision 3): goes back as `wgw:ifMatch`. */
  "wgw:etag"?: string;
  [key: string]: unknown;
};

/** What `Task/set` answers for one create or update: server-set fields only. */
export type JmapTaskSetEntry = {
  id?: JmapId;
  uid?: string | null;
  "wgw:etag"?: string;
};
