import type { AdminAppBootstrap } from "@/lib/api/mock/admin-bootstrap";
import {
  wgwFetchPrincipal,
  wgwInvalidateAccountReads,
  wgwSettingsStateRead,
} from "@/lib/api/wgw/http";
import {
  createAdminTeam,
  createAdminUser,
  destroyAdminTeam,
  destroyAdminUser,
  fetchAdminDirectory,
  resetAdminUserMfa,
  updateAdminTeam,
  updateAdminUser,
  type AdminDirectory,
} from "@/lib/api/wgw/admin-directory";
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
 * The admin page over the wire: users and Teams are `AdminUser` and `AdminTeam` (#3230);
 * settings, the update and search jobs, backups, storage and the test message are the other
 * admin JMAP types (#3231).
 */

const searchJob = (job: unknown): AdminSearchReindexState =>
  mapWgwSearchReindexStateToUI(job as WgwSearchReindexStateResponse);

/** The last full admin data the page was given: a users or Teams write replaces only those two. */
let lastAdminData: AdminUIData | null = null;

function rememberAdminData(data: AdminUIData): AdminUIData {
  lastAdminData = data;
  return data;
}

/** Test-only: forget the last admin data. */
export function resetAdminDataForTests(): void {
  lastAdminData = null;
}

/** Users and Teams, and the other admin JMAP objects (one request each), side by side. */
async function fetchAdminUiData(opts?: { signal?: AbortSignal }): Promise<AdminUIData> {
  const [directory, page] = await Promise.all([fetchAdminDirectory(opts), fetchAdminPage(opts)]);
  return rememberAdminData({
    users: directory.users,
    groups: directory.groups,
    ...mapWgwAdminSettingsToUI(page.settings as unknown as WgwAdminSettings),
    updates: mapWgwUpdateJobToUI(page.update, page.backups),
    searchReindex: searchJob(page.searchReindex),
    // The admin account is the signed-in user.
    currentUser: page.accountId,
    updateLogLines: updateJobLogLines(page.update),
  });
}

/**
 * After a users or Teams write: the lists the write request read back, on top of the last
 * full data (the write changed nothing else); the full read when there is none yet.
 */
async function withDirectory(
  directory: AdminDirectory,
  opts?: { signal?: AbortSignal },
): Promise<AdminUIData> {
  wgwInvalidateAccountReads();
  if (lastAdminData === null) return fetchAdminUiData(opts);
  return rememberAdminData({ ...lastAdminData, users: directory.users, groups: directory.groups });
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

export function createWgwAdminOperations(): AdminAPIOperations {
  const toGroupSlug = (groupIdOrSlug: string): string =>
    groupIdOrSlug.startsWith("principals/groups/")
      ? groupIdOrSlug.slice("principals/groups/".length)
      : groupIdOrSlug;

  return {
    ...createWgwAdminSecurityPolicyOperations(),
    refreshState: (opts) => fetchAdminUiData(opts),
    refreshDirectory: async (opts) => withDirectory(await fetchAdminDirectory(opts), opts),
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
    createUser: async (input, opts) =>
      withDirectory(await createAdminUser(input, opts?.signal), opts),
    updateUser: async (username, input, opts) =>
      withDirectory(await updateAdminUser(username, input, opts?.signal), opts),
    deleteUser: async (username, opts) =>
      withDirectory(await destroyAdminUser(username, opts?.signal), opts),
    resetUserMfa: async (username, opts) =>
      withDirectory(await resetAdminUserMfa(username, opts?.signal), opts),
    createGroup: async (input, opts) =>
      withDirectory(await createAdminTeam(input, opts?.signal), opts),
    updateGroup: async (groupSlug, input, opts) => {
      const slug = toGroupSlug(groupSlug);
      let directory = await updateAdminTeam(
        slug,
        { displayName: input.displayName, members: input.members },
        opts?.signal,
      );
      if (input.teamAdmins) {
        // After the member write: only a member can be team admin, and a removed member has
        // already lost the role. Team admins are the Team's own route, not the admin capability.
        const current = directory.groups.find((group) => group.name === slug)?.teamAdmins ?? [];
        const wanted = input.teamAdmins;
        // One Team/set for every role change (#3227); dismissals are applied after appointments,
        // so the Team keeps a team admin while the list moves from one to another. The Teams
        // client loads here, so it stays out of the entry chunk.
        const roles = {
          ...Object.fromEntries(current.filter((u) => !wanted.includes(u)).map((u) => [u, false])),
          ...Object.fromEntries(wanted.filter((u) => !current.includes(u)).map((u) => [u, true])),
        };
        const { setTeamAdmins } = await import("@/lib/api/wgw/teams");
        await setTeamAdmins(slug, roles);
        if (Object.keys(roles).length > 0) directory = await fetchAdminDirectory(opts);
      }
      return withDirectory(directory, opts);
    },
    deleteGroup: async (groupSlug, opts) =>
      withDirectory(await destroyAdminTeam(toGroupSlug(groupSlug), opts?.signal), opts),
  };
}
