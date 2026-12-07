import { defaultMailDeliveryState } from "@/lib/models/admin-mail-delivery";
import type { AdminAppBootstrap } from "@/lib/api/mock/admin-bootstrap";
import {
  wgwFetch,
  wgwFetchPrincipal,
  wgwInvalidateAccountReads,
  wgwReadJson,
  wgwSettingsStateRead,
} from "@/lib/api/wgw/http";
import { WgwRequestError } from "@/lib/api/wgw/request-error";
import type {
  WgwAdminStateResponse,
  WgwAdminSettingsSaveRequest,
  WgwSearchReindexStateResponse,
  WgwAdminStorageResponse,
  WgwUpdateLogResponse,
  WgwUpdateProgressResponse,
  WgwUpdateStateResponse,
} from "@/lib/api/wgw/types";
import type {
  AdminAPIOperations,
  AdminSearchReindexState,
  AdminStorage,
  AdminStorageKind,
  AdminUIData,
  AdminUpdateBackupItem,
  AdminUpdateCheck,
  AdminUpdateProgress,
  AdminUpdateState,
} from "@/lib/models/admin-types";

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
          package_url: state.latest.package_url,
          checksum_sha256: state.latest.checksum_sha256,
          checksum_signature: state.latest.checksum_signature,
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

export function mapWgwAdminStateToUI(
  state: WgwAdminStateResponse,
  updateLogLines: string[],
  searchReindex: AdminSearchReindexState,
): AdminUIData {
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
    mail: {
      smtpHost: state.mail.smtpHost,
      smtpPort: state.mail.smtpPort,
      smtpSecurity: state.mail.smtpSecurity,
    },
    mailDelivery: state.mailDelivery ?? defaultMailDeliveryState(),
    rtc: {
      stunUrls: state.rtc.stunUrls,
      turnUrls: state.rtc.turnUrls,
      turnSecretSet: state.rtc.turnSecretSet,
      turnStaticCredentialsPresent: state.rtc.turnStaticCredentialsPresent,
      maxPeers: state.rtc.maxPeers,
      maxPeersWithoutRelayTree: state.rtc.maxPeersWithoutRelayTree,
      maxPeersWithRelayTree: state.rtc.maxPeersWithRelayTree,
      maxVideoProfile: state.rtc.maxVideoProfile,
      maxVideoProfileRelay: state.rtc.maxVideoProfileRelay,
      relayTree: state.rtc.relayTree === true,
      debugLogging: state.rtc.debugLogging,
      forceRelay: state.rtc.forceRelay,
    },
    apps: {
      calendars: state.apps.calendars,
      contacts: state.apps.contacts,
      imipExternalEnabled: state.apps.imipExternalEnabled,
      imipHourlyLimit: state.apps.imipHourlyLimit,
      imipDailyLimit: state.apps.imipDailyLimit,
    },
    webdav: {
      sabreUi: state.webdav.sabreUi,
      timezone: state.webdav.timezone,
      baseUri: state.webdav.baseUri,
      authRealm: state.webdav.authRealm,
    },
    mcp: {
      enabled: state.mcp?.enabled ?? false,
      endpointUrl: state.mcp?.endpointUrl ?? null,
    },
    updates: mapWgwUpdateStateToUI(state.updates),
    searchReindex,
    currentUser: state.currentUser,
    logoutUrl: state.logoutUrl,
    securityWarnings: state.securityWarnings,
    updateLogLines,
  };
}

async function fetchAdminState(opts?: { signal?: AbortSignal }): Promise<WgwAdminStateResponse> {
  const res = await wgwFetch("/admin/state", { signal: opts?.signal });
  if (!res.ok) throw new WgwRequestError(`GET /admin/state failed (${res.status})`, res.status);
  return (await wgwReadJson(res)) as WgwAdminStateResponse;
}

export async function fetchAdminUpdateLog(opts?: { signal?: AbortSignal }): Promise<string[]> {
  const res = await wgwFetch("/admin/updates/log", { signal: opts?.signal });
  if (!res.ok) {
    throw new WgwRequestError(`GET /admin/updates/log failed (${res.status})`, res.status);
  }
  const payload = (await wgwReadJson(res)) as WgwUpdateLogResponse;
  return payload.lines;
}

async function fetchAdminUpdateState(opts?: { signal?: AbortSignal }): Promise<AdminUpdateState> {
  const res = await wgwFetch("/admin/updates/state", { signal: opts?.signal });
  if (!res.ok)
    throw new WgwRequestError(`GET /admin/updates/state failed (${res.status})`, res.status);
  return mapWgwUpdateStateToUI((await wgwReadJson(res)) as WgwUpdateStateResponse);
}

async function fetchAdminUpdateProgress(opts?: {
  signal?: AbortSignal;
}): Promise<AdminUpdateProgress> {
  const res = await wgwFetch("/admin/updates/progress", { signal: opts?.signal });
  if (!res.ok)
    throw new WgwRequestError(`GET /admin/updates/progress failed (${res.status})`, res.status);
  return mapWgwUpdateProgressToUI((await wgwReadJson(res)) as WgwUpdateProgressResponse);
}

async function fetchAdminSearchReindexState(opts?: {
  signal?: AbortSignal;
}): Promise<AdminSearchReindexState> {
  const res = await wgwFetch("/admin/search/jobs/current", { signal: opts?.signal });
  if (!res.ok)
    throw new WgwRequestError(`GET /admin/search/jobs/current failed (${res.status})`, res.status);
  return mapWgwSearchReindexStateToUI((await wgwReadJson(res)) as WgwSearchReindexStateResponse);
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

async function fetchAdminStorage(opts?: { signal?: AbortSignal }): Promise<AdminStorage> {
  const res = await wgwFetch("/admin/storage", { signal: opts?.signal });
  if (!res.ok) throw new WgwRequestError(`GET /admin/storage failed (${res.status})`, res.status);
  return mapWgwStorageToUI((await wgwReadJson(res)) as WgwAdminStorageResponse);
}

async function fetchAdminUpdateStateWithWarmup(opts?: {
  signal?: AbortSignal;
}): Promise<AdminUpdateState> {
  let latest = await fetchAdminUpdateState(opts);
  if (latest.inProgress) return latest;
  for (let attempt = 0; attempt < 4; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 350));
    latest = await fetchAdminUpdateState(opts);
    if (latest.inProgress) return latest;
  }
  return latest;
}

/** 503: the server is still starting (fresh install, update). Worth another try. */
function isServiceUnavailable(error: unknown): boolean {
  return (error as { status?: unknown } | null | undefined)?.status === 503;
}

export async function fetchAdminLiveBootstrap(): Promise<AdminAppBootstrap> {
  const maxAttempts = 5;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      const [session, state, logLines] = await Promise.all([
        wgwFetchPrincipal(),
        fetchAdminState(),
        fetchAdminUpdateLog(),
      ]);
      let searchReindex: AdminSearchReindexState = {
        inProgress: false,
        phase: null,
        phaseProgress: null,
        cancelRequested: false,
        lastResult: null,
        logLines: [],
      };
      try {
        searchReindex = await fetchAdminSearchReindexState();
      } catch {
        // Keep admin bootstrap usable if endpoint is unavailable.
      }
      return {
        session,
        data: mapWgwAdminStateToUI(state, logLines, searchReindex),
      };
    } catch (error) {
      if (!isServiceUnavailable(error) || attempt >= maxAttempts) {
        throw error;
      }
      await new Promise((resolve) => setTimeout(resolve, 800 * attempt));
    }
  }

  throw new Error("Could not load admin state.");
}

async function fetchAdminUiData(opts?: { signal?: AbortSignal }): Promise<AdminUIData> {
  const state = await fetchAdminState(opts);
  let logLines: string[] = [];
  try {
    logLines = await fetchAdminUpdateLog(opts);
  } catch {
    // Some deployments can disable or protect update logs. Keep admin usable.
    logLines = [];
  }
  let searchReindex: AdminSearchReindexState = {
    inProgress: false,
    phase: null,
    phaseProgress: null,
    cancelRequested: false,
    lastResult: null,
    logLines: [],
  };
  try {
    searchReindex = await fetchAdminSearchReindexState(opts);
  } catch {
    // Keep admin usable when endpoint is unavailable.
  }
  return mapWgwAdminStateToUI(state, logLines, searchReindex);
}

/**
 * A failed admin write as a typed error: the server's `{ error, code }` body when it sent one
 * (so the toast says why), else the request line. Callers classify on `status` and `code`.
 */
async function adminRequestError(res: Response, fallback: string): Promise<WgwRequestError> {
  let message = fallback;
  let code: string | undefined;
  try {
    const payload = (await res.json()) as { error?: unknown; code?: unknown };
    if (typeof payload.error === "string" && payload.error.trim() !== "") {
      message = payload.error;
    }
    if (typeof payload.code === "string" && payload.code !== "") {
      code = payload.code;
    }
  } catch {
    // Not a JSON body: keep the request line.
  }
  return new WgwRequestError(message, res.status, code);
}

async function readApiError(res: Response, fallback: string): Promise<string> {
  try {
    const payload = (await wgwReadJson(res)) as { error?: string; message?: string };
    const detail = payload.error ?? payload.message;
    if (detail && detail.trim() !== "") {
      return detail;
    }
  } catch {
    try {
      const text = await res.text();
      if (text.trim() !== "") {
        return text.trim();
      }
    } catch {
      // Ignore parse failures and return fallback below.
    }
  }
  return fallback;
}

export function createWgwAdminOperations(): AdminAPIOperations {
  const toGroupSlug = (groupIdOrSlug: string): string =>
    groupIdOrSlug.startsWith("principals/groups/")
      ? groupIdOrSlug.slice("principals/groups/".length)
      : groupIdOrSlug;

  return {
    refreshState: (opts) => fetchAdminUiData(opts),
    saveSettings: async (values, opts) => {
      const payload: WgwAdminSettingsSaveRequest = {
        values,
        ...(opts?.clearSmtpPassword ? { clearSmtpPassword: true } : {}),
        ...(opts?.clearTurnSecret ? { clearTurnSecret: true } : {}),
      };
      const res = await wgwFetch("/admin/settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
        signal: opts?.signal,
      });
      if (!res.ok)
        throw new WgwRequestError(`PUT /admin/settings failed (${res.status})`, res.status);
      wgwSettingsStateRead.invalidate();
      return fetchAdminUiData(opts);
    },
    setAppUrl: async (url, opts) => {
      const res = await wgwFetch("/admin/settings/app-url", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url }),
        signal: opts?.signal,
      });
      if (!res.ok) {
        const message = await readApiError(
          res,
          `PUT /admin/settings/app-url failed (${res.status})`,
        );
        throw new WgwRequestError(message, res.status);
      }
      return fetchAdminUiData(opts);
    },
    sendMailDeliveryTest: async (opts) => {
      const res = await wgwFetch("/admin/mail-delivery/test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(opts?.to ? { to: opts.to } : {}),
        signal: opts?.signal,
      });
      if (!res.ok) {
        const message = await readApiError(
          res,
          `POST /admin/mail-delivery/test failed (${res.status})`,
        );
        throw new WgwRequestError(message, res.status);
      }
      return fetchAdminUiData(opts);
    },
    checkUpdates: async (opts) => {
      const res = await wgwFetch("/admin/update-jobs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ type: "check" }),
        signal: opts?.signal,
      });
      if (!res.ok)
        throw new WgwRequestError(`POST /admin/update-jobs failed (${res.status})`, res.status);
      return fetchAdminUiData(opts);
    },
    setUpdateChannel: async (channel, opts) => {
      const res = await wgwFetch("/admin/updates/channel", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ channel }),
        signal: opts?.signal,
      });
      if (!res.ok) {
        const message = await readApiError(
          res,
          `PUT /admin/updates/channel failed (${res.status})`,
        );
        throw new WgwRequestError(message, res.status);
      }
      return fetchAdminUpdateState(opts);
    },
    refreshUpdateState: (opts) => fetchAdminUpdateState(opts),
    refreshUpdateProgress: (opts) => fetchAdminUpdateProgress(opts),
    applyUpdate: async (version, opts) => {
      const res = await wgwFetch("/admin/update-jobs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ type: "apply", version }),
        signal: opts?.signal,
      });
      if (!res.ok) {
        if (res.status === 400 || res.status === 503) {
          try {
            const updates = await fetchAdminUpdateStateWithWarmup(opts);
            if (updates.inProgress) {
              return updates;
            }
          } catch {
            // Fall through to detailed error below.
          }
        }
        const message = await readApiError(res, `POST /admin/update-jobs failed (${res.status})`);
        throw new WgwRequestError(message, res.status);
      }
      await wgwReadJson(res as Response);
      return fetchAdminUpdateStateWithWarmup(opts);
    },
    cancelUpdate: async (opts) => {
      const res = await wgwFetch("/admin/update-jobs/current", {
        method: "DELETE",
        signal: opts?.signal,
      });
      if (!res.ok)
        throw new WgwRequestError(
          `DELETE /admin/update-jobs/current failed (${res.status})`,
          res.status,
        );
      const payload = (await wgwReadJson(res)) as { state: WgwUpdateStateResponse };
      return mapWgwUpdateStateToUI(payload.state);
    },
    startSearchReindex: async (opts) => {
      const res = await wgwFetch("/admin/search/jobs", { method: "POST", signal: opts?.signal });
      if (!res.ok) {
        const message = await readApiError(res, `POST /admin/search/jobs failed (${res.status})`);
        throw new WgwRequestError(message, res.status);
      }
      await wgwReadJson(res);
      return fetchAdminSearchReindexState(opts);
    },
    refreshSearchReindexState: (opts) => fetchAdminSearchReindexState(opts),
    fetchStorage: (opts) => fetchAdminStorage(opts),
    cancelSearchReindex: async (opts) => {
      const res = await wgwFetch("/admin/search/jobs/current", {
        method: "DELETE",
        signal: opts?.signal,
      });
      if (!res.ok) {
        const message = await readApiError(
          res,
          `DELETE /admin/search/jobs/current failed (${res.status})`,
        );
        throw new WgwRequestError(message, res.status);
      }
      const payload = (await wgwReadJson(res)) as { state: WgwSearchReindexStateResponse };
      return mapWgwSearchReindexStateToUI(payload.state);
    },
    refreshUpdateLog: (opts) => fetchAdminUpdateLog(opts),
    clearUpdateLog: async (opts) => {
      const res = await wgwFetch("/admin/updates/log", { method: "DELETE", signal: opts?.signal });
      if (!res.ok)
        throw new WgwRequestError(`DELETE /admin/updates/log failed (${res.status})`, res.status);
      await wgwReadJson(res);
      return [];
    },
    deleteBackup: async (name, opts) => {
      const res = await wgwFetch(`/admin/backups/${encodeURIComponent(name)}`, {
        method: "DELETE",
        signal: opts?.signal,
      });
      if (!res.ok)
        throw new WgwRequestError(
          `DELETE /admin/backups/${name} failed (${res.status})`,
          res.status,
        );
      await wgwReadJson(res);
      return fetchAdminUiData(opts);
    },
    createBackup: async (opts) => {
      const res = await wgwFetch("/admin/updates/backups", {
        method: "POST",
        signal: opts?.signal,
      });
      if (res.status === 404) {
        throw new WgwRequestError(
          "Manual database backup creation is not available on this server yet.",
          res.status,
        );
      }
      if (!res.ok)
        throw new WgwRequestError(`POST /admin/updates/backups failed (${res.status})`, res.status);
      await wgwReadJson(res);
      return fetchAdminUiData(opts);
    },
    downloadBackup: async (name, opts) => {
      const res = await wgwFetch(`/admin/backups/${encodeURIComponent(name)}`, {
        method: "GET",
        signal: opts?.signal,
      });
      if (!res.ok)
        throw new WgwRequestError(`GET /admin/backups/${name} failed (${res.status})`, res.status);
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      try {
        const anchor = document.createElement("a");
        anchor.href = url;
        anchor.download = name;
        document.body.append(anchor);
        anchor.click();
        anchor.remove();
      } finally {
        URL.revokeObjectURL(url);
      }
    },
    createUser: async (input, opts) => {
      const res = await wgwFetch("/admin/users", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          username: input.username,
          password: input.password,
          displayName: input.displayName,
          email: input.email,
          groups: (input.groups ?? []).filter((group) => group.startsWith("principals/groups/")),
          isAdmin: input.isAdmin ?? false,
        }),
        signal: opts?.signal,
      });
      if (!res.ok) throw await adminRequestError(res, `POST /admin/users failed (${res.status})`);
      await wgwReadJson(res);
      wgwInvalidateAccountReads();
      return fetchAdminUiData(opts);
    },
    updateUser: async (username, input, opts) => {
      const res = await wgwFetch(`/admin/users/${encodeURIComponent(username)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
        signal: opts?.signal,
      });
      if (!res.ok)
        throw await adminRequestError(res, `PATCH /admin/users/${username} failed (${res.status})`);
      await wgwReadJson(res);
      wgwInvalidateAccountReads();
      return fetchAdminUiData(opts);
    },
    deleteUser: async (username, opts) => {
      const res = await wgwFetch(`/admin/users/${encodeURIComponent(username)}`, {
        method: "DELETE",
        signal: opts?.signal,
      });
      if (!res.ok)
        throw await adminRequestError(
          res,
          `DELETE /admin/users/${username} failed (${res.status})`,
        );
      await wgwReadJson(res);
      wgwInvalidateAccountReads();
      return fetchAdminUiData(opts);
    },
    resetUserMfa: async (username, opts) => {
      const path = `/admin/users/${encodeURIComponent(username)}/mfa-resets`;
      const res = await wgwFetch(path, { method: "POST", signal: opts?.signal });
      if (!res.ok) throw await adminRequestError(res, `POST ${path} failed (${res.status})`);
      wgwInvalidateAccountReads();
      return fetchAdminUiData(opts);
    },
    createGroup: async (input, opts) => {
      const res = await wgwFetch("/admin/groups", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: input.name,
          slug: input.name,
          displayName: input.displayName ?? input.name,
        }),
        signal: opts?.signal,
      });
      if (!res.ok)
        throw new WgwRequestError(`POST /admin/groups failed (${res.status})`, res.status);
      await wgwReadJson(res);
      wgwInvalidateAccountReads();
      return fetchAdminUiData(opts);
    },
    updateGroup: async (groupSlug, input, opts) => {
      const slug = toGroupSlug(groupSlug);
      const res = await wgwFetch(`/admin/groups/${encodeURIComponent(slug)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ displayName: input.displayName, members: input.members }),
        signal: opts?.signal,
      });
      if (!res.ok)
        throw new WgwRequestError(`PATCH /admin/groups/${slug} failed (${res.status})`, res.status);
      await wgwReadJson(res);
      if (input.teamAdmins) {
        // After the member write: only a member can be team admin, and a removed member has
        // already lost the role.
        const before = (await fetchAdminState(opts)).groups.find((group) => group.name === slug);
        const current = before?.teamAdmins ?? [];
        const wanted = input.teamAdmins;
        const changes = [
          ...wanted.filter((u) => !current.includes(u)).map((u) => ["PUT", u] as const),
          ...current.filter((u) => !wanted.includes(u)).map((u) => ["DELETE", u] as const),
        ];
        for (const [method, username] of changes) {
          const path = `/teams/${encodeURIComponent(slug)}/admins/${encodeURIComponent(username)}`;
          const roleRes = await wgwFetch(path, { method, signal: opts?.signal });
          if (!roleRes.ok)
            throw new WgwRequestError(
              `${method} ${path} failed (${roleRes.status})`,
              roleRes.status,
            );
        }
      }
      wgwInvalidateAccountReads();
      return fetchAdminUiData(opts);
    },
    deleteGroup: async (groupSlug, opts) => {
      const slug = toGroupSlug(groupSlug);
      const res = await wgwFetch(`/admin/groups/${encodeURIComponent(slug)}`, {
        method: "DELETE",
        signal: opts?.signal,
      });
      if (!res.ok)
        throw new WgwRequestError(
          `DELETE /admin/groups/${slug} failed (${res.status})`,
          res.status,
        );
      await wgwReadJson(res);
      wgwInvalidateAccountReads();
      return fetchAdminUiData(opts);
    },
  };
}
