import type { WgwAdminSecurityWarning } from "@/lib/api/wgw";
import type { AdminSecurityPolicyOperations } from "@/lib/models/admin-security-policy";

export type AdminSection =
  | "users"
  | "email-delivery"
  | "collaboration"
  | "calendar"
  | "general"
  | "health"
  | "backups"
  | "updates"
  | "search"
  | "storage"
  | "mcp"
  | "security";

/** A configuration problem from the admin state. Act on `code`; `message` is for display. */
export type AdminSecurityWarning = WgwAdminSecurityWarning;

export type AdminMailDeliveryTransport = "auto" | "smtp" | "php" | "sendmail";

export type AdminMailDeliverySelectedTransport = "smtp" | "php" | "sendmail" | null;

export type AdminMailDeliveryStatus =
  "accepted_by_transport" | "unavailable" | "connect" | "auth" | "timeout" | "smtp_auth_required";

export type AdminMailDeliveryConfig = {
  from: string;
  transport: AdminMailDeliveryTransport;
  smtpHost: string;
  smtpPort: number;
  smtpSecurity: string;
  smtpUsername: string;
  smtpPasswordSet: boolean;
};

export type AdminMailDeliveryCapability = {
  canSubmit: boolean;
  selectedTransport: AdminMailDeliverySelectedTransport;
  probes: {
    fromConfigured: boolean;
    smtpEligible: boolean;
    smtpAuthRequired: boolean;
    phpMailAvailable: boolean;
    sendmailAvailable: boolean;
  };
};

export type AdminMailDeliveryLastTestSend = {
  accepted: boolean;
  status: AdminMailDeliveryStatus;
  transport: string;
  at: string;
  message: string | null;
};

export type AdminMailDeliveryState = {
  config: AdminMailDeliveryConfig;
  capability: AdminMailDeliveryCapability;
  lastTestSend: AdminMailDeliveryLastTestSend | null;
};

export type AdminUser = {
  id: string;
  username: string;
  email: string;
  displayName: string;
  groups: string[];
  /** ISO 8601 UTC; null when the install did not record it. */
  createdAt: string | null;
  enabled: boolean;
  /** Admin is a role per user, not membership of a Team (#1925). */
  isAdmin: boolean;
  /** Two-factor sign-in is on (#2275); an admin can reset it. */
  mfaEnabled?: boolean;
};

export type AdminGroup = {
  id: string;
  name: string;
  displayName: string;
  /** Usernames of the Team's team admins (#2278). */
  teamAdmins: string[];
};

/** The pre-delivery SMTP endpoint. Email delivery prefills from it when its own host is empty. */
export type AdminMailSettings = {
  smtpHost: string;
  smtpPort: number;
  smtpSecurity: string;
};

export type AdminRtcSettings = {
  stunUrls: string;
  turnUrls: string;
  /** The shared secret is write-only; admin only learns whether one exists. */
  turnSecretSet: boolean;
  /** Credentials left over from the removed static TURN fields. */
  turnStaticCredentialsPresent: boolean;
  /** Highest video profile any client on this instance may send. */
  maxVideoProfile: string;
  /** Highest video profile a sender may use while its pair is relayed. */
  maxVideoProfileRelay: string;
  /** Strong browsers pass a camera on in large calls (#2562). Off by default. */
  relayTree: boolean;
  /** Browsers write detailed RTC logs after a reload. */
  debugLogging: boolean;
  /** Stored switch; served only while a TURN relay is configured. */
  forceRelay: boolean;
};

export type AdminAppsSettings = {
  calendars: boolean;
  contacts: boolean;
  /** When false, Calendar must not email new invitations outside this instance. */
  imipExternalEnabled: boolean;
  /** Maximum outbound invitation emails one user can send per hour. */
  imipHourlyLimit: number;
  /** Maximum outbound invitation emails one user can send per day. */
  imipDailyLimit: number;
};

export type AdminWebdavSettings = {
  sabreUi: boolean;
  timezone: string;
  baseUri: string;
  authRealm: string;
};

export type AdminMcpSettings = {
  enabled: boolean;
  /** Public `/mcp` URL from `WGW_MCP_PUBLIC_ORIGIN` (local only). Null in production. */
  endpointUrl?: string | null;
};

export type AdminUpdateRelease = {
  version: string;
  packageUrl: string;
  checksumSha256: string;
  checksumSignature: string;
};

export type AdminUpdateBackupItem = {
  name: string;
  sizeBytes: number;
  modifiedAt: string | null;
  fromVersion: string | null;
  toVersion: string | null;
  format: string;
  downloadable: boolean;
};

export type AdminUpdateCheck = {
  ok: boolean;
  label: string;
  detail: string;
  status?: string;
};

export type AdminUpdateCurrent = {
  from: string;
  to: string;
  at: string;
};

export type AdminUpdateDownload = {
  downloadedBytes: number;
  totalBytes: number | null;
  percent: number | null;
  updatedAt: string;
};

export type AdminUpdatePhaseProgress = {
  completed: number;
  total: number;
  percent: number;
  updatedAt: string;
};

export type AdminUpdateResult = {
  ok: boolean;
  version: string;
  message: string;
  finishedAt: string | null;
};

/** Release feed the updater follows. Edge is built from main; not for production data. */
export type AdminUpdateChannel = "stable" | "beta" | "edge";

export type AdminUpdateState = {
  installChannel: string | null;
  updateChannel: AdminUpdateChannel;
  installedVersion: string;
  imageTag?: string | null;
  schemaVersion: number;
  latest: AdminUpdateRelease | null;
  updateAvailable: boolean;
  compatible: boolean;
  backups: AdminUpdateBackupItem[];
  checks: AdminUpdateCheck[];
  inProgress: boolean;
  phase: string | null;
  current: AdminUpdateCurrent | null;
  download: AdminUpdateDownload | null;
  phaseProgress: AdminUpdatePhaseProgress | null;
  cancelRequested: boolean;
  cancelAllowed: boolean;
  lastCheckedAt: string | null;
  lastCheckError: string | null;
  lastResult: AdminUpdateResult | null;
};

/** The cheap progress part of the update state (`AdminJob` `update`, progress properties). */
export type AdminUpdateProgress = Pick<
  AdminUpdateState,
  | "inProgress"
  | "phase"
  | "current"
  | "download"
  | "phaseProgress"
  | "cancelRequested"
  | "cancelAllowed"
>;

export type AdminSearchReindexPhaseProgress = {
  completed: number;
  total: number;
  percent: number;
  updatedAt: string;
};

export type AdminSearchReindexResult = {
  ok: boolean;
  message: string;
  finishedAt: string | null;
};

export type AdminSearchReindexState = {
  inProgress: boolean;
  phase: string | null;
  phaseProgress: AdminSearchReindexPhaseProgress | null;
  cancelRequested: boolean;
  lastResult: AdminSearchReindexResult | null;
  logLines: string[];
};

export type AdminUIData = {
  users: AdminUser[];
  groups: AdminGroup[];
  mail: AdminMailSettings;
  mailDelivery: AdminMailDeliveryState;
  rtc: AdminRtcSettings;
  apps: AdminAppsSettings;
  webdav: AdminWebdavSettings;
  mcp: AdminMcpSettings;
  updates: AdminUpdateState;
  searchReindex: AdminSearchReindexState;
  currentUser: string;
  logoutUrl: string;
  securityWarnings: AdminSecurityWarning[];
  updateLogLines: string[];
};

/** What Drive files take up, by kind: counted from the file index, not from the disk. */
export type AdminStorageKind = "images" | "video" | "documents" | "spreadsheets" | "other";

export type AdminStorage = {
  usedBytes: number;
  fileCount: number;
  /** Free space on the disk that holds the files; `null` when the server cannot tell. */
  diskFreeBytes: number | null;
  /** Every kind, in display order. */
  kinds: { kind: AdminStorageKind; fileCount: number; bytes: number }[];
};

export type AdminAPIOperations = AdminSecurityPolicyOperations & {
  refreshState: (opts?: { signal?: AbortSignal }) => Promise<AdminUIData>;
  /** Re-reads only the users and Teams lists (after a push from another tab). */
  refreshDirectory?: (opts?: { signal?: AbortSignal }) => Promise<AdminUIData>;
  saveSettings: (
    values: Record<string, string | number | boolean | null>,
    opts?: { signal?: AbortSignal; clearSmtpPassword?: boolean; clearTurnSecret?: boolean },
  ) => Promise<AdminUIData>;
  setAppUrl: (url: string, opts?: { signal?: AbortSignal }) => Promise<AdminUIData>;
  sendMailDeliveryTest: (opts?: { signal?: AbortSignal; to?: string }) => Promise<AdminUIData>;
  checkUpdates: (opts?: { signal?: AbortSignal }) => Promise<AdminUIData>;
  setUpdateChannel: (
    channel: AdminUpdateChannel,
    opts?: { signal?: AbortSignal },
  ) => Promise<AdminUpdateState>;
  refreshUpdateState: (opts?: { signal?: AbortSignal }) => Promise<AdminUpdateState>;
  /** Update lock, phase and progress (no server checks, no backups) and the search job. */
  refreshJobProgress: (opts?: { signal?: AbortSignal }) => Promise<{
    update: AdminUpdateProgress;
    searchReindex: AdminSearchReindexState;
  }>;
  /** The backups the updater keeps. */
  refreshBackups: (opts?: { signal?: AbortSignal }) => Promise<AdminUpdateBackupItem[]>;
  applyUpdate: (version?: string, opts?: { signal?: AbortSignal }) => Promise<AdminUpdateState>;
  cancelUpdate: (opts?: { signal?: AbortSignal }) => Promise<AdminUpdateState>;
  startSearchReindex: (opts?: { signal?: AbortSignal }) => Promise<AdminSearchReindexState>;
  refreshSearchReindexState: (opts?: { signal?: AbortSignal }) => Promise<AdminSearchReindexState>;
  cancelSearchReindex: (opts?: { signal?: AbortSignal }) => Promise<AdminSearchReindexState>;
  fetchStorage: (opts?: { signal?: AbortSignal }) => Promise<AdminStorage>;
  refreshUpdateLog: (opts?: { signal?: AbortSignal }) => Promise<string[]>;
  clearUpdateLog: (opts?: { signal?: AbortSignal }) => Promise<string[]>;
  deleteBackup: (name: string, opts?: { signal?: AbortSignal }) => Promise<AdminUIData>;
  downloadBackup: (name: string, opts?: { signal?: AbortSignal }) => Promise<void>;
  createBackup: (opts?: { signal?: AbortSignal }) => Promise<AdminUIData>;
  createUser: (
    input: {
      username: string;
      password: string;
      displayName: string;
      email?: string;
      groups?: string[];
      isAdmin?: boolean;
    },
    opts?: { signal?: AbortSignal },
  ) => Promise<AdminUIData>;
  updateUser: (
    username: string,
    input: {
      displayName?: string;
      email?: string;
      password?: string;
      groups?: string[];
      enabled?: boolean;
      isAdmin?: boolean;
    },
    opts?: { signal?: AbortSignal },
  ) => Promise<AdminUIData>;
  deleteUser: (username: string, opts?: { signal?: AbortSignal }) => Promise<AdminUIData>;
  /** Removes the user's authenticator and recovery codes and signs them out everywhere. */
  resetUserMfa: (username: string, opts?: { signal?: AbortSignal }) => Promise<AdminUIData>;
  createGroup: (
    input: { name: string; displayName?: string },
    opts?: { signal?: AbortSignal },
  ) => Promise<AdminUIData>;
  updateGroup: (
    groupSlug: string,
    input: { displayName?: string; members?: string[]; teamAdmins?: string[] },
    opts?: { signal?: AbortSignal },
  ) => Promise<AdminUIData>;
  deleteGroup: (groupSlug: string, opts?: { signal?: AbortSignal }) => Promise<AdminUIData>;
};
