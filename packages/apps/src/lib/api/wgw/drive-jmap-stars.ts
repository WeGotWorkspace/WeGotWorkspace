import {
  driveJmapSession,
  fileNodeToDirectoryEntry,
  fileNodeVirtualPath,
  resolveFileNodeId,
  type DriveJmapSession,
} from "@/lib/api/wgw/drive-jmap";
import type { WgwDriveDirectoryEntry } from "@/lib/api/wgw/types";
import { normalizeApiVirtualPath as normalizePath } from "@/lib/files/api-path";
import type { JmapFileNode, JmapFileNodeFilter } from "@/lib/jmap-client";

/** A path with a dot segment (`.Trash`, `.notes`, app data) never shows in Drive lists. */
function isHiddenPath(path: string): boolean {
  return path.split("/").some((segment) => segment.startsWith("."));
}

/** One `FileNode/query` + `FileNode/get` round trip, as listing entries with their paths. */
async function queryEntries(
  session: DriveJmapSession,
  filter: JmapFileNodeFilter,
  opts: { signal?: AbortSignal; limit?: number },
): Promise<WgwDriveDirectoryEntry[]> {
  const got = await session.fileNodes.queryAndGetFileNodes(session.accountId, filter, opts);
  const entries: WgwDriveDirectoryEntry[] = [];
  for (const node of got.list as JmapFileNode[]) {
    const path = fileNodeVirtualPath(node);
    if (!path || isHiddenPath(path)) continue;
    session.cache.remember(path, node);
    entries.push(fileNodeToDirectoryEntry(path, node));
  }
  return entries;
}

/**
 * The caller's starred files and folders (#3222): `FileNode/query { isStarred: true }`
 * and the nodes, in one request. Replaces `GET /files/starred` plus a listing per parent.
 */
export async function listStarredFileNodeEntries(opts?: {
  signal?: AbortSignal;
}): Promise<WgwDriveDirectoryEntry[]> {
  const session = await driveJmapSession();
  return queryEntries(session, { isStarred: true }, { signal: opts?.signal });
}

/** How long the entries of a stars query answer a by-path read of the same items. */
const STARRED_ENTRIES_FRESH_MS = 5_000;

// The starred view lists the stars, then asks for those entries by path: the stars
// query already returned them, so a fresh answer serves that second call.
let lastStarred: { at: number; byPath: Map<string, WgwDriveDirectoryEntry> } | null = null;

/** The starred paths, remembering their entries for {@link recentStarredEntries}. */
export async function listStarredPaths(opts?: { signal?: AbortSignal }): Promise<string[]> {
  const entries = await listStarredFileNodeEntries(opts);
  lastStarred = {
    at: Date.now(),
    byPath: new Map(entries.map((entry) => [normalizePath(entry.path), entry])),
  };
  return [...lastStarred.byPath.keys()];
}

/** The entries of the last stars query when it is fresh and holds every path; else null. */
export function recentStarredEntries(paths: string[]): WgwDriveDirectoryEntry[] | null {
  const fresh =
    lastStarred && Date.now() - lastStarred.at < STARRED_ENTRIES_FRESH_MS ? lastStarred : null;
  if (!fresh || !paths.every((path) => fresh.byPath.has(path))) return null;
  return paths.flatMap((path) => fresh.byPath.get(path) ?? []);
}

/** Stars or unstars one item for the caller (#3222): `FileNode/set` on `isStarred`. */
export async function setFileNodeStar(
  path: string,
  starred: boolean,
  opts?: { signal?: AbortSignal },
): Promise<void> {
  lastStarred = null;
  const session = await driveJmapSession();
  const nodeId = await resolveFileNodeId(session, path, session.driveUser.username, opts?.signal);
  await session.fileNodes.setFileNodes(
    { accountId: session.accountId, update: { [nodeId]: { isStarred: starred } } },
    { signal: opts?.signal },
  );
}

/** `nameMatch` is a glob: the typed text matches literally. */
function escapeGlob(text: string): string {
  return text.replace(/[\\*?[\]]/g, "\\$&");
}

/**
 * How many matches one search reads before hidden paths are dropped: the old REST
 * search's cap (400), below the server's maxObjectsInGet (500).
 */
const SEARCH_CANDIDATES = 400;

/**
 * Files and folders whose name contains `query`, across every drive the caller can read
 * (#3222): `FileNode/query { nameMatch: "*query*" }`. Replaces `GET /files?search=`.
 * Like the old search: fewer than two characters find nothing, hidden paths are
 * dropped before `limit` is applied, and names that start with the query come first,
 * then folders, then by name.
 */
export async function searchFileNodeEntries(
  query: string,
  limit: number,
  opts?: { signal?: AbortSignal },
): Promise<WgwDriveDirectoryEntry[]> {
  const trimmed = query.trim();
  if (trimmed.length < 2) return [];
  const session = await driveJmapSession();
  const entries = await queryEntries(
    session,
    { nameMatch: `*${escapeGlob(trimmed)}*` },
    { signal: opts?.signal, limit: SEARCH_CANDIDATES },
  );
  const needle = trimmed.toLowerCase();
  const rank = (entry: WgwDriveDirectoryEntry) =>
    entry.name.toLowerCase().startsWith(needle) ? 0 : 1;
  return entries
    .sort(
      (a, b) =>
        rank(a) - rank(b) ||
        (a.type === b.type ? 0 : a.type === "dir" ? -1 : 1) ||
        a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" }),
    )
    .slice(0, Math.max(1, limit));
}
