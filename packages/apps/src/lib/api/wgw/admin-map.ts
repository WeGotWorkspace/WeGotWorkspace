import { defaultMailDeliveryState } from "@/lib/models/admin-mail-delivery";
import type {
  WgwAdminSettings,
  WgwAdminStateResponse,
  WgwAdminStorageResponse,
  WgwSearchReindexStateResponse,
  WgwUpdateProgressResponse,
  WgwUpdateStateResponse,
} from "@/lib/api/wgw/types";
import type {
  AdminSearchReindexState,
  AdminStorage,
  AdminStorageKind,
  AdminUIData,
  AdminUpdateBackupItem,
  AdminUpdateCheck,
  AdminUpdateProgress,
  AdminUpdateState,
} from "@/lib/models/admin-types";

/**
 * The admin page's data from its wire shapes: Users and Teams from `GET /admin/state` (until
 * #3230), everything else from the admin JMAP objects (#3231).
 */
function coerceUpdateBackupItem(input: AdminUpdateBackupItem): AdminUpdateBackupItem {
  return {
    name: input.name,
    sizeBytes: input.sizeBytes,
    modifiedAt: input.modifiedAt ?? null,
    fromVersion: input.fromVersion ?? null,
    toVersion: input.toVersion ?? null,
    format: input.format,
    downloadable: input.downloadable,
  };
}

function coerceUpdateCheck(input: AdminUpdateCheck): AdminUpdateCheck {
  return {
    ok: input.ok,
    label: input.label,
    detail: input.detail,
    status: input.status,
  };
}

export function mapWgwUpdateProgressToUI(state: WgwUpdateProgressResponse): AdminUpdateProgress {
  return {
    inProgress: state.inProgress,
    phase: state.phase ?? null,
    current: state.current
      ? { from: state.current.from, to: state.current.to, at: state.current.at }
      : null,
    download: state.download
      ? {
          downloadedBytes: state.download.downloadedBytes,
          totalBytes: state.download.totalBytes ?? null,
          percent: state.download.percent ?? null,
          updatedAt: state.download.updatedAt,
        }
      : null,
    phaseProgress: state.phaseProgress
      ? {
          completed: state.phaseProgress.completed,
          total: state.phaseProgress.total,
          percent: state.phaseProgress.percent,
          updatedAt: state.phaseProgress.updatedAt,
        }
      : null,
    cancelRequested: state.cancelRequested,
    cancelAllowed: state.cancelAllowed,
  };
}

export function mapWgwUpdateStateToUI(state: WgwUpdateStateResponse): AdminUpdateState {
  return {
    installChannel: state.installChannel ?? null,
    updateChannel: state.updateChannel ?? "stable",
    installedVersion: state.installedVersion,
    schemaVersion: state.schemaVersion,
    latest: state.latest
      ? {
          version: state.latest.version,
          packageUrl: state.latest.packageUrl,
          checksumSha256: state.latest.checksumSha256,
          checksumSignature: state.latest.checksumSignature,
        }
      : null,
    updateAvailable: state.updateAvailable,
    compatible: state.compatible,
    backups: state.backups.map((item) => coerceUpdateBackupItem(item)),
    checks: state.checks.map((check) => coerceUpdateCheck(check)),
    ...mapWgwUpdateProgressToUI(state),
    lastCheckedAt: state.lastCheckedAt ?? null,
    lastCheckError: state.lastCheckError ?? null,
    lastResult: state.lastResult
      ? {
          ok: state.lastResult.ok,
          version: state.lastResult.version,
          message: state.lastResult.message,
          finishedAt: state.lastResult.finishedAt ?? null,
        }
      : null,
  };
}

export function mapWgwSearchReindexStateToUI(
  state: WgwSearchReindexStateResponse,
): AdminSearchReindexState {
  return {
    inProgress: state.inProgress,
    phase: state.phase ?? null,
    phaseProgress: state.phaseProgress
      ? {
          completed: state.phaseProgress.completed,
          total: state.phaseProgress.total,
          percent: state.phaseProgress.percent,
          updatedAt: state.phaseProgress.updatedAt,
        }
      : null,
    cancelRequested: state.cancelRequested,
    lastResult: state.lastResult
      ? {
          ok: state.lastResult.ok,
          message: state.lastResult.message,
          finishedAt: state.lastResult.finishedAt ?? null,
        }
      : null,
    logLines: Array.isArray(state.logLines) ? state.logLines : [],
  };
}

const STORAGE_KIND_ORDER: readonly AdminStorageKind[] = [
  "images",
  "video",
  "documents",
  "spreadsheets",
  "other",
];

export function mapWgwStorageToUI(response: WgwAdminStorageResponse): AdminStorage {
  const byKind = new Map(response.kinds.map((row) => [row.kind, row]));
  return {
    usedBytes: response.usedBytes,
    fileCount: response.fileCount,
    diskFreeBytes: response.diskFreeBytes,
    // A fixed order, so a server that adds a kind later does not reshuffle the page.
    kinds: STORAGE_KIND_ORDER.map((kind) => ({
      kind,
      fileCount: byKind.get(kind)?.fileCount ?? 0,
      bytes: byKind.get(kind)?.bytes ?? 0,
    })),
  };
}

/** Users and Teams (`GET /admin/state`, until #3230) as the admin page holds them. */
export function mapWgwAdminDirectoryToUI(
  state: WgwAdminStateResponse,
): Pick<AdminUIData, "users" | "groups"> {
  return {
    users: state.users.map((user) => ({
      id: user.id,
      username: user.username,
      email: user.email,
      displayName: user.displayName,
      groups: user.groups,
      createdAt: user.createdAt,
      enabled: user.enabled !== false,
      isAdmin: user.isAdmin === true,
      mfaEnabled: (user as { mfaEnabled?: unknown }).mfaEnabled === true,
    })),
    groups: state.groups.map((group) => ({
      id: group.id,
      name: group.name,
      displayName: group.displayName,
      teamAdmins: group.teamAdmins,
    })),
  };
}

/** The `AdminSettings` object as the settings part of the admin page. */
export function mapWgwAdminSettingsToUI(
  settings: WgwAdminSettings,
): Pick<
  AdminUIData,
  "mail" | "mailDelivery" | "rtc" | "apps" | "webdav" | "mcp" | "logoutUrl" | "securityWarnings"
> {
  return {
    mail: {
      smtpHost: settings.mail.smtpHost,
      smtpPort: settings.mail.smtpPort,
      smtpSecurity: settings.mail.smtpSecurity,
    },
    mailDelivery: settings.mailDelivery ?? defaultMailDeliveryState(),
    rtc: {
      stunUrls: settings.rtc.stunUrls,
      turnUrls: settings.rtc.turnUrls,
      turnSecretSet: settings.rtc.turnSecretSet,
      turnStaticCredentialsPresent: settings.rtc.turnStaticCredentialsPresent,
      maxVideoProfile: settings.rtc.maxVideoProfile,
      maxVideoProfileRelay: settings.rtc.maxVideoProfileRelay,
      relayTree: settings.rtc.relayTree === true,
      debugLogging: settings.rtc.debugLogging,
      forceRelay: settings.rtc.forceRelay,
    },
    apps: {
      calendars: settings.apps.calendars,
      contacts: settings.apps.contacts,
      imipExternalEnabled: settings.apps.imipExternalEnabled,
      imipHourlyLimit: settings.apps.imipHourlyLimit,
      imipDailyLimit: settings.apps.imipDailyLimit,
    },
    webdav: {
      sabreUi: settings.webdav.sabreUi,
      timezone: settings.webdav.timezone,
      baseUri: settings.webdav.baseUri,
      authRealm: settings.webdav.authRealm,
    },
    mcp: {
      enabled: settings.mcp?.enabled ?? false,
      endpointUrl: settings.mcp?.endpointUrl ?? null,
    },
    logoutUrl: settings.logoutUrl,
    securityWarnings: settings.securityWarnings,
  };
}

/** The `AdminBackup` objects as the backup list of the update state. */
export function mapWgwBackupsToUI(backups: unknown[]): AdminUpdateBackupItem[] {
  return (backups as AdminUpdateBackupItem[]).map((item) => coerceUpdateBackupItem(item));
}

/** The `update` job and the `AdminBackup` objects as the update state the page shows. */
export function mapWgwUpdateJobToUI(job: unknown, backups: unknown[]): AdminUpdateState {
  const update = job as Omit<WgwUpdateStateResponse, "backups">;
  return {
    ...mapWgwUpdateStateToUI({ ...update, backups: [] } as WgwUpdateStateResponse),
    backups: mapWgwBackupsToUI(backups),
  };
}

/** The `update` job's log lines (empty when the job has none). */
export function updateJobLogLines(job: unknown): string[] {
  const lines = (job as { logLines?: unknown } | null)?.logLines;
  return Array.isArray(lines)
    ? lines.filter((line): line is string => typeof line === "string")
    : [];
}
