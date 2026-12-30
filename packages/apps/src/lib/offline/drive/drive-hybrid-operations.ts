import { createWgwDriveOperations } from "@/lib/api/wgw/drive";
import {
  ensureTrashFolder,
  listTrashEntryNames,
  resolveFreeName,
} from "@/lib/files/drive-entry-names";
import { normalizeApiVirtualPath, isDriveTrashApiPath } from "@/lib/files/drive-path-utils";
import { readDriveTreeRoots } from "@/lib/offline/drive/drive-tree-sync";
import type { DriveAPIOperations, DriveAppBootstrap, DriveUIData } from "@/lib/files/drive-types";
import { isServerUnreachableError, readBrowserOnline } from "@/lib/offline/core/browser-online";
import {
  ConnectivitySyncRunner,
  ConnectivitySyncRunnerRegistry,
} from "@/lib/offline/core/connectivity-sync-runner";
import {
  enqueueOutboxMutation,
  listOutboxMutationsForDomain,
} from "@/lib/offline/core/outbox-store";
import { clearDocsCollabOfflinePersistence } from "@/lib/collab/docs-collab-persistence";
import { isDocsCollabEditablePath } from "@/lib/files/docs-collab-text-files";
import {
  applyDocsStarToggle,
  readDocsStarredPaths,
  writeDocsStarredPaths,
} from "@/lib/offline/docs/docs-stars-store";
import { removeDocsAvailability } from "@/lib/offline/docs/docs-availability-store";
import {
  addCreatedDriveEntry,
  buildOfflineDriveUIData,
  listAllCachedDriveFiles,
  migrateDriveEntryPath,
  readDirectoryEntriesFromCache,
  readCachedDriveNodeId,
  readDriveBootstrapFromCache,
  readDriveChildNames,
  readDriveEntryFromCache,
  removeDriveEntriesUnderPrefix,
  searchDriveEntriesFromCache,
  writeDriveBootstrapToCache,
} from "@/lib/offline/drive/drive-directory-offline-store";
import { refreshDriveDirectoryCache } from "@/lib/offline/drive/drive-metadata-sync";
import {
  removeDriveAvailability,
  normalizeDriveAvailabilityPath,
} from "@/lib/offline/drive/drive-availability-store";
import {
  migrateDriveContentBlobPath,
  removeDriveContentBlob,
} from "@/lib/offline/drive/drive-content-sync";
import {
  fetchDriveFolderOncePerBrowser,
  listenForSharedDriveFolderFetches,
} from "@/lib/offline/drive/drive-folder-fetch-share";
import { getDocsSyncRunner } from "@/lib/offline/docs/docs-sync-runner";
import { notifyDriveRemoteChange } from "@/lib/offline/drive/drive-file-node-push";
import {
  createHybridSetTags,
  createHybridSetTagsBulk,
} from "@/lib/offline/shared/drive-tag-operations";
import { DRIVE_DOMAIN } from "@/lib/offline/drive/drive-schema";
import { DOCS_DOMAIN } from "@/lib/offline/docs/docs-schema";
import type { DriveOutboxPayload } from "@/lib/offline/drive/drive-outbox-flush";
import {
  flushDriveOutbox,
  removeOutboxMutationsForDrivePath,
  type DriveOutboxFlushResult,
} from "@/lib/offline/drive/drive-outbox-flush";
import {
  downloadOfflineDriveFile,
  readOfflineDriveFileBlob,
} from "@/lib/offline/drive/drive-offline-read";
import { reportDriveSyncConflicts } from "@/lib/offline/drive/drive-sync-conflicts";
import { moveDocsPageSetupOverride } from "@/lib/docs-page-setup";
import {
  applyDriveSidecarPathMigration,
  nextPathAfterRename,
} from "@/lib/offline/shared/drive-sidecar-mutations";
import {
  onlineOnlyDownloadFolder,
  onlineOnlyDownloadSelection,
} from "@/lib/offline/shared/zip-download-online-only";
import { isPendingUploadFolderPath } from "@/lib/offline/drive/upload/drive-upload-folder-placeholders";
import { withUploadPlaceholders } from "@/lib/offline/drive/upload/drive-upload-placeholders";
import {
  driveUploadQueueOperations,
  queueOfflineDriveUploadFiles,
} from "@/lib/offline/drive/upload/drive-upload-operations";
import {
  rememberOfflineDriveUsername,
  readOfflineDriveUsername,
} from "@/lib/offline/core/offline-session";

function rethrowUnlessOfflineQueue(error: unknown, signal?: AbortSignal): void {
  if (signal?.aborted) throw error;
  if (error instanceof DOMException && error.name === "AbortError") throw error;
  if (!isServerUnreachableError(error)) throw error;
}

const syncRunnerRegistry = new ConnectivitySyncRunnerRegistry<DriveOutboxFlushResult>(DRIVE_DOMAIN);

async function flushDriveOutboxTask(username: string): Promise<DriveOutboxFlushResult> {
  // Docs home queues its rename, trash and star here, at the path of a Doc
  // created offline. When that name was taken, the Docs flush keeps both and
  // retargets these rows; sent first, they would hit the server's file. Wait
  // for a Docs flush that starts now, so one already running with an older
  // snapshot of its outbox does not count (#2063 C4).
  await getDocsSyncRunner(username).flushAfterWrite();
  const result = await flushDriveOutbox(username);
  reportDriveSyncConflicts(result.stateMismatches);
  // Every view of the tree, and an editor that held its text for a queued
  // rename of its file (#2063 C4), reads again: the writes are on the server.
  if (result.flushed > 0) notifyDriveRemoteChange(username);
  return result;
}

/**
 * A Doc created offline whose create is still queued sits at `path` (or under
 * it). That name may belong to another device's file until the create lands
 * and keeps both; a write sent now would hit that file. It queues behind the
 * create instead: the Drive flush sends the Docs outbox first, which aims it
 * at the name the create got (#2063 C4).
 */
async function waitsForQueuedDocsCreate(
  username: string,
  path: string,
): Promise<"exact" | "under" | null> {
  const target = normalizeApiVirtualPath(path);
  let found: "under" | null = null;
  for (const row of await listOutboxMutationsForDomain(username, DOCS_DOMAIN)) {
    let payload: { op?: string; apiPath?: string } | null = null;
    try {
      payload = JSON.parse(row.payload) as { op?: string; apiPath?: string };
    } catch {
      continue;
    }
    if (payload?.op !== "create" || !payload.apiPath) continue;
    const created = normalizeApiVirtualPath(payload.apiPath);
    if (created === target) return "exact";
    if (created.startsWith(`${target}/`)) found = "under";
  }
  return found;
}

/** `setTags` and `setTagsBulk` of the hybrid Drive operations (#2402). */
function hybridTagOperations(
  username: string,
  live: DriveAPIOperations,
  flushAfterWrite: () => void,
): Pick<DriveAPIOperations, "setTags" | "setTagsBulk"> {
  const notify = () => notifyDriveRemoteChange(username);
  const setTags = createHybridSetTags(
    username,
    live,
    DRIVE_DOMAIN,
    notify,
    () => void flushAfterWrite(),
  );
  return { setTags, setTagsBulk: createHybridSetTagsBulk(username, live, setTags, notify) };
}

function runnerFor(username: string): ConnectivitySyncRunner<DriveOutboxFlushResult> {
  return syncRunnerRegistry.getOrCreate(username, async () => flushDriveOutboxTask(username));
}

export function getDriveSyncRunner(
  username: string,
): ConnectivitySyncRunner<DriveOutboxFlushResult> {
  return runnerFor(username);
}

async function queueDriveOutbox(username: string, payload: DriveOutboxPayload): Promise<void> {
  await enqueueOutboxMutation(username, {
    id: crypto.randomUUID(),
    domain: DRIVE_DOMAIN,
    op: payload.op,
    payload: JSON.stringify(payload),
  });
  // The connection may be back already: the write raced the reconnect (whose
  // flush found nothing yet), or a flaky network failed it while the browser
  // said online. No reconnect follows then, so send it now (#2104).
  if (readBrowserOnline()) void runnerFor(username).flushAfterWrite();
}

/** Permanent delete is not queued: it cannot be undone, so it waits for a connection. */
export const DRIVE_DELETE_NEEDS_CONNECTION = "Deleting permanently needs a connection.";

/**
 * The server's stars with this device's queued stars and unstars on top, in
 * queue order (#1563). A read of the stars online would otherwise drop a star
 * queued offline from the shared cache until it lands.
 */
async function withQueuedStars(username: string, serverPaths: string[]): Promise<string[]> {
  const rows = await listOutboxMutationsForDomain(username, DRIVE_DOMAIN);
  const paths = new Set(serverPaths.map((path) => normalizeApiVirtualPath(path)));
  for (const row of [...rows].sort((a, b) => a.createdAt - b.createdAt)) {
    let payload: DriveOutboxPayload | null = null;
    try {
      payload = JSON.parse(row.payload) as DriveOutboxPayload;
    } catch {
      continue;
    }
    if (payload?.op !== "star") continue;
    const path = normalizeApiVirtualPath(payload.path);
    if (payload.starred) paths.add(path);
    else paths.delete(path);
  }
  return [...paths];
}

/**
 * App-only side effects of a file write (#2063 C4). Drive's factory owns the
 * write, the outbox and the tree; an app that keeps more per file (Docs: the
 * open editor's path, its local text) adds it here instead of a second factory.
 */
export type HybridDriveWriteHooks = {
  /** `from` now lives at `to`: a rename or move, sent or queued. Not a trash. */
  onMoved?: (from: string, to: string) => Promise<void>;
  /** A star or unstar was written on this device, sent or queued. */
  onStarred?: () => void;
};

async function offlineQueuedDriveData(username: string, cwd: string): Promise<DriveUIData> {
  const cached = await readCachedDriveState(username, cwd);
  if (cached) return cached;

  const bootstrap = await readDriveBootstrapFromCache(username);
  if (bootstrap) {
    return buildOfflineDriveUIData(bootstrap, cwd, []);
  }
  return {
    user: { username: "", name: "", role: "user", roots: [] },
    cwd,
    directory: { location: cwd, files: [] },
  };
}

async function readCachedDriveState(username: string, cwd: string): Promise<DriveUIData | null> {
  const bootstrap = await readDriveBootstrapFromCache(username);
  if (!bootstrap) return null;
  const entries = await readDirectoryEntriesFromCache(username, cwd);
  return buildOfflineDriveUIData(bootstrap, cwd, entries);
}

/** The tree has a row for `cwd`, or it is an account root (those have no row; an empty one is still known). */
async function isKnownTreeFolder(username: string, cwd: string): Promise<boolean> {
  if (await readDriveEntryFromCache(username, cwd)) return true;
  const path = normalizeApiVirtualPath(cwd);
  if (path === normalizeApiVirtualPath(`/users/${username}`)) return true;
  const roots = await readDriveTreeRoots(username);
  return [...(roots?.values() ?? [])].some((root) => normalizeApiVirtualPath(root) === path);
}

/**
 * One folder from the tree for an app that has no Drive bootstrap (Docs home
 * offline: the Move and New document dialogs), or null when the tree does not
 * know the folder.
 */
async function readTreeFolderWithoutBootstrap(
  username: string,
  cwd: string,
): Promise<DriveUIData | null> {
  const entries = await readDirectoryEntriesFromCache(username, cwd);
  if (entries.length === 0 && !(await isKnownTreeFolder(username, cwd))) return null;
  return {
    user: { username, name: username, role: "user", roots: [] },
    cwd,
    directory: { location: cwd, files: entries },
  };
}

/** A folder an upload has not created yet: only this device has it, as placeholders. */
async function pendingUploadFolderState(username: string, cwd: string) {
  return (await isPendingUploadFolderPath(username, cwd))
    ? readCachedDriveState(username, cwd)
    : null;
}

async function clearTrashedLocalState(username: string, room: string): Promise<void> {
  if (isDocsCollabEditablePath(room)) {
    await clearDocsCollabOfflinePersistence(room);
  }
  await removeDriveAvailability(username, room);
  await removeDocsAvailability(username, room);
}

/**
 * A trash the server applied: the tree rows move under Trash (`area:
 * "trash"`), so the folder and the Trash view both show it at once (#2063
 * C3). Its offline copy, pending writes and collab room go.
 */
async function applyTrashSideEffects(
  username: string,
  from: string,
  trashedPath: string,
): Promise<void> {
  const apiPath = normalizeApiVirtualPath(from);
  const room = normalizeDriveAvailabilityPath(apiPath);
  await removeOutboxMutationsForDrivePath(username, apiPath);
  await migrateDriveEntryPath(username, apiPath, normalizeApiVirtualPath(trashedPath));
  await removeDriveContentBlob(username, apiPath);
  await clearTrashedLocalState(username, room);
}

/**
 * A trash queued offline: the row and its stored body move into Trash on this
 * device, so the Trash view lists it before the server knows and an undo can
 * move it back (#2063 C4).
 */
async function applyQueuedTrashSideEffects(
  username: string,
  from: string,
  trashPath: string,
): Promise<void> {
  const apiPath = normalizeApiVirtualPath(from);
  const room = normalizeDriveAvailabilityPath(apiPath);
  await removeOutboxMutationsForDrivePath(username, apiPath);
  await migrateDriveEntryPath(username, apiPath, trashPath);
  await migrateDriveContentBlobPath(
    username,
    normalizeDriveAvailabilityPath(apiPath),
    normalizeDriveAvailabilityPath(trashPath),
  );
  await clearTrashedLocalState(username, room);
}

async function applyOfflineRenameSideEffects(
  username: string,
  from: string,
  destination: string,
  to: string,
): Promise<void> {
  await applyDriveSidecarPathMigration(username, from, destination, to);
}

export function createHybridDriveOperations(
  username: string,
  bootstrap?: DriveAppBootstrap | null,
  hooks: HybridDriveWriteHooks = {},
): DriveAPIOperations {
  const live = createWgwDriveOperations(bootstrap?.data.cwd ?? "/");
  let cachedBootstrap = bootstrap ?? null;
  // Before the first change: another tab's listing can come before this tab asks.
  listenForSharedDriveFolderFetches();

  const ensureBootstrap = async (): Promise<DriveAppBootstrap | null> => {
    if (cachedBootstrap) return cachedBootstrap;
    cachedBootstrap = await readDriveBootstrapFromCache(username);
    return cachedBootstrap;
  };

  /** Write a live listing to this tab's bootstrap and the shared cache. */
  const commitListing = async (data: DriveUIData): Promise<void> => {
    if (cachedBootstrap) {
      cachedBootstrap = { ...cachedBootstrap, data };
      await writeDriveBootstrapToCache(username, cachedBootstrap);
    }
    await refreshDriveDirectoryCache(username, data);
  };

  /**
   * `changeDir`. With `wave` (a refresh after a change) the tabs that show
   * this folder share one fetch. That read writes nothing: only the listing
   * the share returns is committed, and not when `signal` is already aborted.
   */
  const openDir = async (
    to: string,
    opts?: { signal?: AbortSignal; wave?: number },
  ): Promise<DriveUIData> => {
    const target = normalizeApiVirtualPath(to);
    const pending = await pendingUploadFolderState(username, target);
    if (pending) return pending;
    if (readBrowserOnline()) {
      try {
        let data: DriveUIData;
        if (opts?.wave === undefined) {
          data = await live.changeDir(target, { signal: opts?.signal });
          await commitListing(data);
        } else {
          data = await fetchDriveFolderOncePerBrowser({
            username,
            path: target,
            wave: opts.wave,
            fetchLive: (signal = opts.signal) => live.listDirectory(target, { signal }),
            signal: opts.signal,
          });
          if (opts.signal?.aborted) throw new DOMException("Aborted", "AbortError");
          await commitListing(data);
        }
        if (cachedBootstrap && cachedBootstrap.data !== data) {
          cachedBootstrap = { ...cachedBootstrap, data };
        }
        return withUploadPlaceholders(username, data);
      } catch (error) {
        rethrowUnlessOfflineQueue(error, opts?.signal);
      }
    }
    const boot = await ensureBootstrap();
    const cached = boot ? await readCachedDriveState(username, target) : null;
    if (cached) return cached;
    throw new Error("This folder is not available offline.");
  };

  return {
    ...live,
    localTree: true,
    refreshState: async (opts) => {
      if (readBrowserOnline()) {
        try {
          const data = await live.refreshState(opts);
          const nextBootstrap: DriveAppBootstrap = {
            session: cachedBootstrap?.session ?? {
              user: { username, displayName: username },
            },
            data,
          };
          cachedBootstrap = nextBootstrap;
          await writeDriveBootstrapToCache(username, nextBootstrap);
          rememberOfflineDriveUsername(username);
          await refreshDriveDirectoryCache(username, data);
          return withUploadPlaceholders(username, data);
        } catch (error) {
          rethrowUnlessOfflineQueue(error, opts?.signal);
        }
      }
      const boot = await ensureBootstrap();
      const cached = boot ? await readCachedDriveState(username, boot.data.cwd) : null;
      if (cached) return cached;
      throw new Error("Drive is not available offline yet.");
    },
    changeDir: (to, opts) => openDir(to, opts),
    refreshDir: (to, opts) => openDir(to, opts),
    readCachedDirectory: async (at) => {
      const cached = await readCachedDriveState(username, normalizeApiVirtualPath(at));
      return cached && cached.directory.files.length > 0 ? cached : null;
    },
    listDirectory: async (at, opts) => {
      const target = normalizeApiVirtualPath(at);
      const pending = await pendingUploadFolderState(username, target);
      if (pending) return pending;
      if (readBrowserOnline()) {
        try {
          const data = await live.listDirectory(target, opts);
          await refreshDriveDirectoryCache(username, data);
          return withUploadPlaceholders(username, data);
        } catch (error) {
          rethrowUnlessOfflineQueue(error, opts?.signal);
        }
      }
      const boot = await ensureBootstrap();
      const cached = boot
        ? await readCachedDriveState(username, target)
        : await readTreeFolderWithoutBootstrap(username, target);
      if (cached) return cached;
      throw new Error("This folder is not available offline.");
    },
    // The Drive home (All Files) is the server's search index online; offline it
    // lists the cached files of every drive instead of failing on `/search`.
    listAllFiles: async (input, opts) => {
      if (readBrowserOnline() && live.listAllFiles) {
        try {
          return await live.listAllFiles(input, opts);
        } catch (error) {
          rethrowUnlessOfflineQueue(error, opts?.signal);
        }
      }
      return listAllCachedDriveFiles(username, input);
    },
    search: async (query, opts) => {
      if (readBrowserOnline()) {
        try {
          return await live.search(query, opts);
        } catch (error) {
          rethrowUnlessOfflineQueue(error, opts?.signal);
        }
      }
      return searchDriveEntriesFromCache(username, query, opts?.limit);
    },
    // The live client answers a create with its bootstrap folder's listing; the
    // tree views read the new row from the tree instead (#2063 C3).
    createFolder: async (input, opts) => {
      const data = await live.createFolder(input, { ...opts, refreshState: false });
      await addCreatedDriveEntry(username, input.cwd, input.name, "dir");
      notifyDriveRemoteChange(username);
      return data;
    },
    createFile: async (input, opts) => {
      const data = await live.createFile(input, { ...opts, refreshState: false });
      await addCreatedDriveEntry(username, input.cwd, input.name, "file");
      notifyDriveRemoteChange(username);
      return data;
    },
    renameItem: async (input, opts) => {
      const destination = normalizeApiVirtualPath(input.destination);
      const isTrash = isDriveTrashApiPath(destination, username);
      const waitsForCreate = await waitsForQueuedDocsCreate(username, input.from);
      if (readBrowserOnline() && !waitsForCreate) {
        try {
          if (isTrash) {
            await ensureTrashFolder(live, username, new Set(), opts?.signal);
          }
          let to = input.to;
          if (isTrash) {
            const trashNames = await listTrashEntryNames(live, destination, opts?.signal);
            to = resolveFreeName(input.to, trashNames);
          }
          const data = await live.renameItem({ ...input, to }, opts);
          if (isTrash) {
            const trashed = nextPathAfterRename(input.from, destination, to);
            await applyTrashSideEffects(username, input.from, trashed);
            moveDocsPageSetupOverride(input.from, trashed);
          } else {
            await applyDriveSidecarPathMigration(username, input.from, input.destination, input.to);
            await hooks.onMoved?.(input.from, nextPathAfterRename(input.from, destination, to));
          }
          notifyDriveRemoteChange(username);
          return data;
        } catch (error) {
          rethrowUnlessOfflineQueue(error, opts?.signal);
        }
      }
      const from = normalizeApiVirtualPath(input.from);
      // A pull already put another device's file on the queued create's path:
      // its row stays there, so the kept-both flush leaves it on that name and
      // the queued write moves this device's own file (#2063 C4).
      // Only the create's own path can collide, not a folder above it.
      const holdsServerFile =
        waitsForCreate === "exact" && !!(await readCachedDriveNodeId(username, from));
      let to = input.to;
      if (isTrash) {
        // Offline the names already in Trash come from the tree (dot names too).
        to = resolveFreeName(input.to, await readDriveChildNames(username, destination));
        const trashed = nextPathAfterRename(from, destination, to);
        if (!holdsServerFile) await applyQueuedTrashSideEffects(username, from, trashed);
        moveDocsPageSetupOverride(from, trashed);
      } else if (!holdsServerFile) {
        await applyOfflineRenameSideEffects(username, from, destination, input.to);
      } else {
        moveDocsPageSetupOverride(from, nextPathAfterRename(from, destination, input.to));
      }
      notifyDriveRemoteChange(username);
      const payload: DriveOutboxPayload = isTrash
        ? { op: "trash", from, destination, to }
        : { op: "rename", from, destination, to: input.to };
      await queueDriveOutbox(username, payload);
      // An editor of this file in another tab follows it now, while both are offline.
      if (!isTrash) await hooks.onMoved?.(from, nextPathAfterRename(from, destination, input.to));
      return offlineQueuedDriveData(username, destination);
    },
    listEntriesByPaths: async (paths, opts) => {
      if (readBrowserOnline()) {
        try {
          return await live.listEntriesByPaths(paths, opts);
        } catch (error) {
          rethrowUnlessOfflineQueue(error, opts?.signal);
        }
      }
      // Offline the tree answers; a path it does not hold is left out.
      const entries = await Promise.all(
        paths.map((path) => readDriveEntryFromCache(username, normalizeApiVirtualPath(path))),
      );
      return entries.filter((entry): entry is NonNullable<typeof entry> => entry !== null);
    },
    deleteItems: async (paths, opts) => {
      if (!readBrowserOnline()) throw new Error(DRIVE_DELETE_NEEDS_CONNECTION);
      try {
        const data = await live.deleteItems(paths, opts);
        // Its rows leave the tree at once.
        for (const path of paths) {
          await removeDriveEntriesUnderPrefix(username, normalizeApiVirtualPath(path));
        }
        notifyDriveRemoteChange(username);
        return data;
      } catch (error) {
        rethrowUnlessOfflineQueue(error, opts?.signal);
        throw new Error(DRIVE_DELETE_NEEDS_CONNECTION);
      }
    },
    uploadFiles: async (input, opts) => {
      if (readBrowserOnline()) {
        try {
          return await live.uploadFiles(input, opts);
        } catch (error) {
          rethrowUnlessOfflineQueue(error, opts?.signal);
        }
      }
      const cwd = normalizeApiVirtualPath(input.cwd);
      // Offline the files wait in the upload queue as Blobs, never as base64.
      await queueOfflineDriveUploadFiles(username, input);
      return offlineQueuedDriveData(username, cwd);
    },
    ...hybridTagOperations(username, live, () => runnerFor(username).flushAfterWrite()),
    ...driveUploadQueueOperations(username),
    downloadFile: async (path, opts) => {
      const normalized = normalizeApiVirtualPath(path);
      if (readBrowserOnline()) {
        try {
          await live.downloadFile(normalized, opts);
          return;
        } catch (error) {
          rethrowUnlessOfflineQueue(error, opts?.signal);
        }
      }
      await downloadOfflineDriveFile(username, normalized);
    },
    downloadFolder: onlineOnlyDownloadFolder(live),
    downloadSelection: onlineOnlyDownloadSelection(live),
    readFileBlob: async (path, opts) => {
      const normalized = normalizeApiVirtualPath(path);
      if (readBrowserOnline()) {
        try {
          return await live.readFileBlob(normalized, opts);
        } catch (error) {
          rethrowUnlessOfflineQueue(error, opts?.signal);
        }
      }
      const blob = await readOfflineDriveFileBlob(username, normalized);
      if (!blob) {
        throw new Error("This file is not available offline.");
      }
      return blob;
    },
    listStars: async (opts) => {
      if (readBrowserOnline()) {
        try {
          const paths = await withQueuedStars(username, await live.listStars(opts));
          await writeDocsStarredPaths(username, paths);
          return paths;
        } catch (error) {
          rethrowUnlessOfflineQueue(error, opts?.signal);
        }
      }
      return readDocsStarredPaths(username);
    },
    setStar: async (input, opts) => {
      const path = normalizeApiVirtualPath(input.path);
      if (readBrowserOnline() && !(await waitsForQueuedDocsCreate(username, path))) {
        try {
          await live.setStar({ path, starred: input.starred }, opts);
          await applyDocsStarToggle(username, path, input.starred);
          hooks.onStarred?.();
          return;
        } catch (error) {
          rethrowUnlessOfflineQueue(error, opts?.signal);
        }
      }
      await applyDocsStarToggle(username, path, input.starred);
      await queueDriveOutbox(username, { op: "star", path, starred: input.starred });
      hooks.onStarred?.();
    },
  };
}

export async function flushDriveOutboxForAccount(
  username?: string | null,
): Promise<DriveOutboxFlushResult | null> {
  const resolved = username ?? readOfflineDriveUsername();
  if (!resolved) return null;
  return (await runnerFor(resolved).flush()) ?? null;
}
