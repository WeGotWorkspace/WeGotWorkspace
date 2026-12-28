import {
  driveJmapSession,
  fileNodeToDirectoryEntry,
  fileNodeVirtualPath,
  resolveFileNodeId,
  type DriveJmapSession,
} from "@/lib/api/wgw/drive-jmap";
import type { WgwDriveDirectoryEntry } from "@/lib/api/wgw/types";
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

/** Stars or unstars one item for the caller (#3222): `FileNode/set` on `isStarred`. */
export async function setFileNodeStar(
  path: string,
  starred: boolean,
  opts?: { signal?: AbortSignal },
): Promise<void> {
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
 * Files whose name contains `query`, across every drive the caller can read (#3222):
 * `FileNode/query { nodeType: "file", nameMatch: "*query*" }`. Replaces `GET /files?search=`.
 * Like the old search, fewer than two characters find nothing.
 */
export async function searchFileNodeEntries(
  query: string,
  limit: number,
  opts?: { signal?: AbortSignal },
): Promise<WgwDriveDirectoryEntry[]> {
  const trimmed = query.trim();
  if (trimmed.length < 2) return [];
  const session = await driveJmapSession();
  return queryEntries(
    session,
    { nodeType: "file", nameMatch: `*${escapeGlob(trimmed)}*` },
    { signal: opts?.signal, limit: Math.max(1, limit) },
  );
}
