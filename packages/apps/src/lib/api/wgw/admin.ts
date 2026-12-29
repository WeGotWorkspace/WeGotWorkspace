import { apiErrorText } from "@/lib/api/wgw/error-text";
import type { AdminAppBootstrap } from "@/lib/api/mock/admin-bootstrap";
import {
  wgwFetch,
  wgwFetchPrincipal,
  wgwInvalidateAccountReads,
  wgwReadJson,
  wgwSettingsStateRead,
} from "@/lib/api/wgw/http";
import { createWgwAdminSecurityPolicyOperations } from "@/lib/api/wgw/admin-security-policy";
import {
  deleteAdminBackup,
  downloadAdminBackup,
  fetchAdminBackups,
  fetchAdminJob,
  fetchAdminJobProgress,
  fetchAdminPage,
  fetchAdminSingleton,
  fetchAdminUpdateWithBackups,
  sendAdminMailDeliveryTest,
  startAdminJob,
  updateAdminJob,
  updateAdminSingleton,
} from "@/lib/api/wgw/admin-jmap";
import {
  mapWgwAdminDirectoryToUI,
  mapWgwAdminSettingsToUI,
  mapWgwBackupsToUI,
  mapWgwSearchReindexStateToUI,
  mapWgwStorageToUI,
  mapWgwUpdateJobToUI,
  mapWgwUpdateProgressToUI,
  updateJobLogLines,
} from "@/lib/api/wgw/admin-map";
import { WgwRequestError } from "@/lib/api/wgw/request-error";
import type {
  WgwAdminSettings,
  WgwAdminStateResponse,
  WgwAdminStorageResponse,
  WgwSearchReindexStateResponse,
  WgwUpdateProgressResponse,
} from "@/lib/api/wgw/types";
import type {
  AdminAPIOperations,
  AdminSearchReindexState,
  AdminUIData,
  AdminUpdateState,
} from "@/lib/models/admin-types";

/**
 * The admin page over the wire. Users and Teams still come from `GET /admin/state` and the
 * `/admin/users` and `/admin/groups` routes (#3230); settings, the update and search jobs,
 * backups, storage and the test message are the admin JMAP types (#3231).
 */

async function fetchAdminState(opts?: { signal?: AbortSignal }): Promise<WgwAdminStateResponse> {
  const res = await wgwFetch("/admin/state", { signal: opts?.signal });
  if (!res.ok) throw new WgwRequestError(`GET /admin/state failed (${res.status})`, res.status);
  return (await wgwReadJson(res)) as WgwAdminStateResponse;
}

const searchJob = (job: unknown): AdminSearchReindexState =>
  mapWgwSearchReindexStateToUI(job as WgwSearchReindexStateResponse);

/** Users and Teams (REST) and the admin JMAP objects (one request), side by side. */
async function fetchAdminUiData(opts?: { signal?: AbortSignal }): Promise<AdminUIData> {
  const [state, page] = await Promise.all([fetchAdminState(opts), fetchAdminPage(opts)]);
  return {
    ...mapWgwAdminDirectoryToUI(state),
    ...mapWgwAdminSettingsToUI(page.settings as unknown as WgwAdminSettings),
    updates: mapWgwUpdateJobToUI(page.update, page.backups),
    searchReindex: searchJob(page.searchReindex),
    // The admin account is the signed-in user.
    currentUser: page.accountId,
    updateLogLines: updateJobLogLines(page.update),
  };
}

async function fetchAdminUpdateState(opts?: { signal?: AbortSignal }): Promise<AdminUpdateState> {
  const { update, backups } = await fetchAdminUpdateWithBackups(opts);
  return mapWgwUpdateJobToUI(update, backups);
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
      const [session, data] = await Promise.all([wgwFetchPrincipal(), fetchAdminUiData()]);
      return { session, data };
    } catch (error) {
      if (!isServiceUnavailable(error) || attempt >= maxAttempts) {
        throw error;
      }
      await new Promise((resolve) => setTimeout(resolve, 800 * attempt));
    }
  }

  throw new Error("Could not load admin state.");
}

/**
 * A failed admin write as a typed error: the server's `{ error, code }` body when it sent one
 * (so the toast says why), else the request line. Callers classify on `status` and `code`.
 */
async function adminRequestError(res: Response, fallback: string): Promise<WgwRequestError> {
  let message = fallback;
  let code: string | undefined;
  try {
    const payload = (await res.json()) as { code?: unknown };
    message = apiErrorText(payload) ?? message;
    if (typeof payload.code === "string" && payload.code !== "") {
      code = payload.code;
    }
  } catch {
    // Not a JSON body: keep the request line.
  }
  return new WgwRequestError(message, res.status, code);
}

export function createWgwAdminOperations(): AdminAPIOperations {
  const toGroupSlug = (groupIdOrSlug: string): string =>
    groupIdOrSlug.startsWith("principals/groups/")
      ? groupIdOrSlug.slice("principals/groups/".length)
      : groupIdOrSlug;

  return {
    ...createWgwAdminSecurityPolicyOperations(),
    refreshState: (opts) => fetchAdminUiData(opts),
    saveSettings: async (values, opts) => {
      await updateAdminSingleton(
        "AdminSettings",
        {
          values,
          ...(opts?.clearSmtpPassword ? { clearSmtpPassword: true } : {}),
          ...(opts?.clearTurnSecret ? { clearTurnSecret: true } : {}),
        },
        opts,
      );
      wgwSettingsStateRead.invalidate();
      return fetchAdminUiData(opts);
    },
    setAppUrl: async (url, opts) => {
      await updateAdminSingleton("AdminSettings", { appUrl: url }, opts);
      return fetchAdminUiData(opts);
    },
    sendMailDeliveryTest: async (opts) => {
      await sendAdminMailDeliveryTest(opts);
      return fetchAdminUiData(opts);
    },
    checkUpdates: async (opts) => {
      await startAdminJob({ kind: "update", action: "check" }, opts);
      return fetchAdminUiData(opts);
    },
    setUpdateChannel: async (channel, opts) => {
      await updateAdminSingleton("AdminSettings", { updateChannel: channel }, opts);
      return fetchAdminUpdateState(opts);
    },
    refreshUpdateState: (opts) => fetchAdminUpdateState(opts),
    refreshJobProgress: async (opts) => {
      const { update, searchReindex } = await fetchAdminJobProgress(opts);
      return {
        update: mapWgwUpdateProgressToUI(update as unknown as WgwUpdateProgressResponse),
        searchReindex: searchJob(searchReindex),
      };
    },
    refreshBackups: async (opts) => mapWgwBackupsToUI(await fetchAdminBackups(opts)),
    applyUpdate: async (version, opts) => {
      try {
        await startAdminJob(
          { kind: "update", action: "apply", ...(version ? { version } : {}) },
          opts,
        );
      } catch (error) {
        const status = (error as { status?: unknown }).status;
        if (status === 400 || status === 503) {
          try {
            const updates = await fetchAdminUpdateStateWithWarmup(opts);
            if (updates.inProgress) return updates;
          } catch {
            // Fall through to the refusal below.
          }
        }
        throw error;
      }
      return fetchAdminUpdateStateWithWarmup(opts);
    },
    cancelUpdate: async (opts) => {
      await updateAdminJob("update", { cancelRequested: true }, opts);
      return fetchAdminUpdateState(opts);
    },
    startSearchReindex: async (opts) =>
      searchJob(await startAdminJob({ kind: "search_reindex" }, opts)),
    refreshSearchReindexState: async (opts) =>
      searchJob(await fetchAdminJob("search_reindex", opts)),
    fetchStorage: async (opts) =>
      mapWgwStorageToUI(await fetchAdminSingleton<WgwAdminStorageResponse>("AdminStorage", opts)),
    cancelSearchReindex: async (opts) =>
      searchJob(await updateAdminJob("search_reindex", { cancelRequested: true }, opts)),
    refreshUpdateLog: async (opts) =>
      updateJobLogLines(await fetchAdminJob("update", { ...opts, properties: ["id", "logLines"] })),
    clearUpdateLog: async (opts) => {
      await updateAdminJob("update", { logLines: [] }, { ...opts, properties: ["id", "logLines"] });
      return [];
    },
    deleteBackup: async (name, opts) => {
      await deleteAdminBackup(name, opts);
      return fetchAdminUiData(opts);
    },
    // The server has never offered a manual backup: the updater makes one before each update.
    createBackup: () =>
      Promise.reject(
        new WgwRequestError(
          "Manual database backup creation is not available on this server yet.",
          404,
        ),
      ),
    downloadBackup: (name, opts) => downloadAdminBackup(name, opts),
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
