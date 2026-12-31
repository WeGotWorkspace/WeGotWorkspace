/**
 * Core JMAP (RFC 8620) wire types. Only the subset needed by this client is modeled;
 * unknown properties are preserved via index signatures where round-tripping matters.
 */

/** JMAP Id (RFC 8620 section 1.2). */
export type JmapId = string;

/** Opaque per-datatype state string used by /get, /changes and /set. */
export type JmapState = string;

export const CORE_CAPABILITY = "urn:ietf:params:jmap:core";
export const CALENDARS_CAPABILITY = "urn:ietf:params:jmap:calendars";
export const CONTACTS_CAPABILITY = "urn:ietf:params:jmap:contacts";
export const FILENODE_CAPABILITY = "urn:ietf:params:jmap:filenode";
export const NOTES_CAPABILITY = "urn:wgw:jmap:notes";
/** draft-ietf-jmap-tasks-07 (#3170): TaskList/* and Task/*. */
export const TASKS_CAPABILITY = "urn:ietf:params:jmap:tasks";
export const CHAT_CAPABILITY = "urn:wgw:jmap:chat";
/** Vendor Drive shares and invitations (#3223): FileShare, FileShareInvite, FileSharePath. */
export const FILESHARE_CAPABILITY = "urn:wgw:jmap:fileshare";
/** WGW vendor capability (#3224): ThreadEntry/* — comment threads on Docs files, tasks and other subjects. */
export const THREADS_CAPABILITY = "urn:wgw:jmap:threads";
/** WGW vendor capability (#1909): TeamMember/get and TeamMember/getAvailability. */
export const AVAILABILITY_CAPABILITY = "urn:wgw:jmap:availability";
/** WGW vendor capability (#3227): Team/get|changes|set and TeamCandidate/query|get. */
export const TEAMS_CAPABILITY = "urn:wgw:jmap:teams";
/**
 * WGW vendor capability: Mailbox/get over the IMAP mailbox connected in Settings, with
 * RFC 8621 Mailbox objects. Becomes `urn:ietf:params:jmap:mail` once Email exists.
 */
export const MAIL_CAPABILITY = "urn:wgw:jmap:mail";
/** Vendor suite-wide notification inbox (the bell). */
export const NOTIFICATIONS_CAPABILITY = "urn:wgw:jmap:notifications";
/** Vendor organization-admin capability: AdminUser and AdminTeam (#3230), the settings, jobs and
 * backups (#3231). Admins only. */
export const ADMIN_CAPABILITY = "urn:wgw:jmap:admin";
/** RFC 9404 Blob/upload and Blob/get. */
export const BLOB_CAPABILITY = "urn:ietf:params:jmap:blob";
/** WGW extension (#1500): assemble one blob from parts in bounded steps. */
export const BLOB_ASSEMBLY_CAPABILITY = "https://wegotworkspace.org/jmap/blob-assembly";
/** WGW extension (#1500): `expectedBlobId` on FileNode/set update, SetError `versionMismatch`. */
export const FILENODE_VERSION_CHECK_CAPABILITY =
  "https://wegotworkspace.org/jmap/filenode-version-check";
/**
 * WGW extension (#2063 S1): `FileNode/query` takes a `node_id` keyset
 * (`idAfter`, sort on `id`) and `asOfState`; `FileNode/get` returns `path`.
 */
export const FILENODE_TREE_CAPABILITY = "https://wegotworkspace.org/jmap/filenode-tree";
/** WGW extension (#2063 S3): `FileNode/get` returns `shareFlags` for nodes the caller owns. */
export const FILENODE_SHARE_FLAGS_CAPABILITY =
  "https://wegotworkspace.org/jmap/filenode-share-flags";
/**
 * WGW extension (#3222): `FileNode/get` returns the caller's own `isStarred`, `FileNode/set`
 * updates it, and `FileNode/query` filters on it.
 */
export const FILENODE_STARS_CAPABILITY = "https://wegotworkspace.org/jmap/filenode-stars";
/** WGW extension (#3222): the account capability is the Drive context `{ name, role, roots }`. */
export const DRIVE_CONTEXT_CAPABILITY = "https://wegotworkspace.org/jmap/drive-context";
/** RFC 9425 Quota/get: one Drive quota per writable root (#1500). */
export const QUOTA_CAPABILITY = "urn:ietf:params:jmap:quota";
/** Vendor account security (#3229): AppPassword, Device and McpGrant of the caller. */
export const ACCOUNT_SECURITY_CAPABILITY = "urn:wgw:jmap:account-security";
/** WGW vendor capability (#3225): FileVersion/* — version history of text files. */
export const VERSIONS_CAPABILITY = "urn:wgw:jmap:versions";
/** Vendor (#3221): the caller's own `UserSettings` singleton (profile and account settings). */
export const SETTINGS_CAPABILITY = "urn:wgw:jmap:settings";

export type JmapAccount = {
  name: string;
  isPersonal: boolean;
  isReadOnly: boolean;
  accountCapabilities: Record<string, unknown>;
};

/** The Session resource (RFC 8620 section 2). */
export type JmapSession = {
  capabilities: Record<string, unknown>;
  accounts: Record<JmapId, JmapAccount>;
  primaryAccounts: Record<string, JmapId>;
  username: string;
  apiUrl: string;
  downloadUrl: string;
  uploadUrl: string;
  eventSourceUrl: string;
  state: string;
  [key: string]: unknown;
};

/** A single method call or response: `[name, arguments, methodCallId]`. */
export type JmapInvocation = [name: string, args: Record<string, unknown>, methodCallId: string];

export type JmapRequest = {
  using: string[];
  methodCalls: JmapInvocation[];
  createdIds?: Record<JmapId, JmapId>;
};

export type JmapResponse = {
  methodResponses: JmapInvocation[];
  createdIds?: Record<JmapId, JmapId>;
  sessionState: string;
};

/** Method-level error args (RFC 8620 section 3.6.2), returned as an `error` invocation. */
export type JmapMethodErrorArgs = {
  type: string;
  description?: string;
  [key: string]: unknown;
};

/** SetError (RFC 8620 section 5.3). */
export type JmapSetError = {
  type: string;
  description?: string;
  properties?: string[];
  [key: string]: unknown;
};

/** Standard /get method (RFC 8620 section 5.1). */
export type GetArgs = {
  accountId: JmapId;
  ids?: JmapId[] | null;
  properties?: string[] | null;
};

export type GetResponse<T> = {
  accountId: JmapId;
  state: JmapState;
  list: T[];
  notFound: JmapId[];
};

/** Standard /changes method (RFC 8620 section 5.2). */
export type ChangesArgs = {
  accountId: JmapId;
  sinceState: JmapState;
  maxChanges?: number;
};

export type ChangesResponse = {
  accountId: JmapId;
  oldState: JmapState;
  newState: JmapState;
  hasMoreChanges: boolean;
  created: JmapId[];
  updated: JmapId[];
  destroyed: JmapId[];
};

/** Standard /set method (RFC 8620 section 5.3). */
export type SetArgs<T> = {
  accountId: JmapId;
  ifInState?: JmapState | null;
  create?: Record<JmapId, T> | null;
  update?: Record<JmapId, Record<string, unknown>> | null;
  destroy?: JmapId[] | null;
};

export type SetResponse<T> = {
  accountId: JmapId;
  oldState: JmapState | null;
  newState: JmapState;
  created?: Record<JmapId, Partial<T>> | null;
  updated?: Record<JmapId, Partial<T> | null> | null;
  destroyed?: JmapId[] | null;
  notCreated?: Record<JmapId, JmapSetError> | null;
  notUpdated?: Record<JmapId, JmapSetError> | null;
  notDestroyed?: Record<JmapId, JmapSetError> | null;
};

/** Standard /query method (RFC 8620 section 5.5). */
export type QueryArgs = {
  accountId: JmapId;
  filter?: Record<string, unknown> | null;
  sort?: Array<Record<string, unknown>> | null;
  position?: number;
  limit?: number;
  calculateTotal?: boolean;
};

export type QueryResponse = {
  accountId: JmapId;
  queryState: JmapState;
  canCalculateChanges: boolean;
  position: number;
  ids: JmapId[];
  total?: number;
  limit?: number;
};

/** Standard /queryChanges method (RFC 8620 section 5.6). */
export type QueryChangesArgs = {
  accountId: JmapId;
  filter?: Record<string, unknown> | null;
  sort?: Array<Record<string, unknown>> | null;
  sinceQueryState: JmapState;
  maxChanges?: number;
  upToId?: JmapId | null;
  calculateTotal?: boolean;
};

export type QueryChangesResponse = {
  accountId: JmapId;
  oldQueryState: JmapState;
  newQueryState: JmapState;
  total?: number;
  removed: JmapId[];
  added: Array<{ id: JmapId; index: number }>;
};
