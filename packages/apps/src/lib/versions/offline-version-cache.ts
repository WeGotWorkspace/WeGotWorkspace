import { fetchFileVersionContent, fetchFileVersions } from "@/lib/api/wgw/file-versions";
import type { WgwOfflineDatabase } from "@/lib/offline/core/offline-db";
import { docsAvailabilityTable } from "@/lib/offline/docs/docs-schema";
import { driveAvailabilityTable } from "@/lib/offline/drive/drive-schema";
import { versionCacheTable, type VersionCacheRow } from "@/lib/offline/versions/versions-schema";
import { versionsDb } from "@/lib/versions/offline-checkpoint-store";
import type { FileVersion } from "@/lib/versions/types";
import { VERSION_LIMITS } from "@/lib/versions/types";

/**
 * History cache of files available offline (Epic #2399, spec § Offline,
 * History cache): the version list, and the content of versions from the
 * last `HISTORY_CACHE_DAYS` days. It is filled when the history is read
 * online (the panel) and after this device's checkpoints reached the server.
 * Nothing polls for it.
 */

const DAY_MS = 24 * 60 * 60 * 1000;
const CACHE_WINDOW_MS = VERSION_LIMITS.HISTORY_CACHE_DAYS * DAY_MS;
/** Contents fetched in one fill at most; the rest wait for the next one. */
const CONTENTS_PER_FILL = 30;

export type CachedFileHistory = {
  versions: FileVersion[];
  cachedAt: number;
};

export type HistoryCacheDeps = {
  fetchVersions: (nodeId: string) => Promise<FileVersion[]>;
  fetchContent: (versionId: string) => Promise<string>;
  now?: () => number;
};

const liveDeps: HistoryCacheDeps = {
  fetchVersions: async (nodeId) => (await fetchFileVersions(nodeId)).versions,
  fetchContent: (versionId) => fetchFileVersionContent(versionId),
};

function listId(nodeId: string): string {
  return `list:${nodeId}`;
}

function contentId(versionId: string): string {
  return `content:${versionId}`;
}

/** Drive path segments from the file up to its top folder. */
function selfAndAncestors(path: string): string[] {
  const parts = path.replace(/^\/+/, "").split("/").filter(Boolean);
  return parts.map((_, i) => parts.slice(0, parts.length - i).join("/"));
}

/** A file is available offline when Docs pinned it or Drive keeps it or a folder above it. */
export async function isFileAvailableOffline(
  db: WgwOfflineDatabase,
  file: { nodeId: string; path?: string | null },
): Promise<boolean> {
  const docs = docsAvailabilityTable(db);
  if ((await docs.where("nodeId").equals(file.nodeId).count()) > 0) return true;
  if (!file.path) return false;
  const paths = selfAndAncestors(file.path);
  if ((await docs.where("id").anyOf(paths).count()) > 0) return true;
  return (await driveAvailabilityTable(db).where("id").anyOf(paths).count()) > 0;
}

/** Whether a version's content is kept: from the last `HISTORY_CACHE_DAYS` days. */
export function isWithinHistoryCache(version: FileVersion, now: number): boolean {
  const time = Date.parse(version.effectiveTime);
  return Number.isFinite(time) && now - time <= CACHE_WINDOW_MS;
}

/** Stores a version list read online, when the file is available offline. */
export async function cacheVersionList(
  db: WgwOfflineDatabase,
  nodeId: string,
  versions: FileVersion[],
  now: number = Date.now(),
): Promise<void> {
  await versionCacheTable(db).put({
    id: listId(nodeId),
    nodeId,
    kind: "list",
    cachedAt: now,
    versions,
  });
}

/** Stores a version's text if it is recent enough. The open head has no fixed text. */
export async function cacheVersionContent(
  db: WgwOfflineDatabase,
  nodeId: string,
  version: FileVersion,
  text: string,
  now: number = Date.now(),
): Promise<void> {
  if (version.sealedAt === null || !isWithinHistoryCache(version, now)) return;
  await versionCacheTable(db).put({
    id: contentId(version.versionId),
    nodeId,
    kind: "content",
    cachedAt: now,
    versionId: version.versionId,
    effectiveTime: version.effectiveTime,
    text,
  });
}

export async function readCachedHistory(
  db: WgwOfflineDatabase,
  nodeId: string,
): Promise<CachedFileHistory | null> {
  const row = await versionCacheTable(db).get(listId(nodeId));
  return row?.versions ? { versions: row.versions, cachedAt: row.cachedAt } : null;
}

export async function readCachedVersionContent(
  db: WgwOfflineDatabase,
  versionId: string,
): Promise<string | null> {
  const row = await versionCacheTable(db).get(contentId(versionId));
  return row?.text ?? null;
}

/** Ids of the versions whose content this browser holds. */
export async function cachedContentIds(
  db: WgwOfflineDatabase,
  nodeId: string,
): Promise<Set<string>> {
  const rows = await versionCacheTable(db).where("nodeId").equals(nodeId).toArray();
  return new Set(
    rows.flatMap((row) => (row.kind === "content" && row.versionId ? [row.versionId] : [])),
  );
}

/** Drops contents older than the cache window and every row of other files' gone lists. */
export async function pruneVersionCache(
  db: WgwOfflineDatabase,
  nodeId: string,
  keep: ReadonlySet<string>,
  now: number = Date.now(),
): Promise<void> {
  const table = versionCacheTable(db);
  const rows = await table.where("nodeId").equals(nodeId).toArray();
  const stale = rows.filter(
    (row: VersionCacheRow) =>
      row.kind === "content" &&
      (!row.versionId ||
        !keep.has(row.versionId) ||
        now - Date.parse(row.effectiveTime ?? "") > CACHE_WINDOW_MS),
  );
  await table.bulkDelete(stale.map((row) => row.id));
}

/**
 * Fills the cache of one offline file from the server: the list, then the
 * missing contents of the last 30 days (newest first, a bounded number per
 * fill), then drops what fell out. A file that is not available offline is
 * left alone.
 */
export async function fillOfflineVersionCache(
  file: { nodeId: string; path?: string | null },
  deps: HistoryCacheDeps = liveDeps,
  known?: FileVersion[],
): Promise<void> {
  const db = versionsDb();
  if (!db || !(await isFileAvailableOffline(db, file))) return;
  const now = deps.now?.() ?? Date.now();
  const versions = known ?? (await deps.fetchVersions(file.nodeId));
  await cacheVersionList(db, file.nodeId, versions, now);
  const recent = versions.filter((v) => v.sealedAt !== null && isWithinHistoryCache(v, now));
  const have = await cachedContentIds(db, file.nodeId);
  const missing = recent.filter((v) => !have.has(v.versionId)).slice(0, CONTENTS_PER_FILL);
  for (const version of missing) {
    try {
      await cacheVersionContent(
        db,
        file.nodeId,
        version,
        await deps.fetchContent(version.versionId),
        now,
      );
    } catch (error) {
      // One unreadable version (corrupt, thinned since the list) must not stop the rest.
      console.warn("[versions] could not cache a version", version.versionId, error);
    }
  }
  await pruneVersionCache(db, file.nodeId, new Set(recent.map((v) => v.versionId)), now);
}
