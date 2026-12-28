import { withCallerSignal } from "@/lib/jmap-client/core/caller-signal";
import { DriveTransportError, fetchDriveUser } from "@/lib/api/wgw/drive-user";
import {
  createWgwJmapClient,
  toApiRelativePath,
  wgwSessionOwner,
} from "@/lib/api/wgw/wgw-jmap-client";
import { UnexpectedApiResponseError } from "@/lib/api/api-error";
import { wgwFetch, wgwGuestSharePath, wgwIsGuestSession } from "@/lib/api/wgw/http";
import { fetchDriveSharedWithMe } from "@/lib/api/wgw/drive-shares";
import { collaboratorProjectFolders } from "@/lib/api/wgw/drive-project-folders";
import {
  CORE_CAPABILITY,
  FILENODE_CAPABILITY,
  FILENODE_SHARE_FLAGS_CAPABILITY,
  FILENODE_TREE_CAPABILITY,
  JmapClient,
  QUOTA_CAPABILITY,
  JmapFileNodePathCache,
  JmapFileNodesClient,
  JmapSetItemError,
  type JmapFileNode,
} from "@/lib/jmap-client";
import { normalizeApiVirtualPath as normalizePath, parentAndName } from "@/lib/files/api-path";
import {
  DRIVE_READ_BLOB_MAX_BYTES,
  DriveFileTooLargeToOpenError,
} from "@/lib/files/read-blob-limit";
import {
  readDriveUploadCapabilities,
  rememberDriveSessionCapabilities,
  type DriveUploadCapabilities,
} from "@/lib/api/wgw/drive-upload-capabilities";
import type { WgwDriveDirectoryEntry } from "@/lib/api/wgw/types";
import type { DriveMutationOpts, DriveUIData, DriveUploadProgress } from "@/lib/files/drive-types";

export { DRIVE_READ_BLOB_MAX_BYTES, DriveFileTooLargeToOpenError };

export const JMAP_MAX_SIZE_UPLOAD_DEFAULT = 25_000_000;

/** The path walked off the server. Status 404 so a queued mutation is not retried. */
export class FileNodeNotFoundError extends Error {
  readonly status = 404;

  constructor(path: string) {
    super(`FileNode not found: ${path}`);
    this.name = "FileNodeNotFoundError";
  }
}

/**
 * Home was absent after a successful top-level query.
 * No HTTP status: an empty index is usually a session glitch, and the outbox must keep retrying.
 * A missing group root does not reach this error; it falls through to UnsupportedDrivePathError (404).
 */
export class FileNodeRootUnavailableError extends Error {
  constructor(prefix: string) {
    super(`FileNode root unavailable: ${prefix}`);
    this.name = "FileNodeRootUnavailableError";
  }
}

/**
 * Path is outside home, group roots, and shared roots.
 * `status = 404` is a classification choice, not a server response. Retrying an
 * unsupported path does not help, so the queued mutation stays permanent.
 * Narrow window: `loadSharedRoots` can succeed and still omit a share the server
 * temporarily left out, which would make a valid mutation permanent.
 * `fetchDriveSharedWithMe` throws on a real HTTP failure, so that window is narrow.
 */
export class UnsupportedDrivePathError extends Error {
  readonly status = 404;

  constructor(path: string) {
    super(`Unsupported drive path: ${path}`);
    this.name = "UnsupportedDrivePathError";
  }
}

export { DriveTransportError, fetchDriveUser } from "@/lib/api/wgw/drive-user";

export type DriveJmapSession = {
  client: JmapClient;
  fileNodes: JmapFileNodesClient;
  cache: JmapFileNodePathCache;
  accountId: string;
  maxSizeUpload: number;
  /** Blob, blob assembly, and version check support (#1500). */
  uploadCapabilities: DriveUploadCapabilities;
  /** The Session advertises `urn:ietf:params:jmap:quota` (Drive free space per root). */
  quota?: boolean;
  /** The server pages the tree by `node_id` keyset and returns `path` (#2063 S1). */
  treeKeyset?: boolean;
  /** `FileNode/get` returns `shareFlags` (#2063 S3). */
  shareFlags?: boolean;
  /** `maxCallsInRequest` from the core capability. */
  maxCallsInRequest?: number;
  /** `maxObjectsInGet` from the core capability. */
  maxObjectsInGet?: number;
  uploadUrl: string;
  downloadUrl: string;
  sharedRootPaths: Set<string>;
  /**
   * A share-link guest's shared folder (#1715). The guest account's only
   * top-level node is that folder, so it stands in for home and shared roots.
   */
  guestRootPath?: string;
};

let cachedSession: DriveJmapSession | null = null;
/** Which sign-in the cached Session belongs to: a member, or a guest share path. */
let cachedSessionOwner: string | null = null;
/** A Session being built: Drive modules that start together share it and its path cache. */
let pendingSession: { owner: string; promise: Promise<DriveJmapSession> } | null = null;
/** A top-level lookup in flight per Session, joined by every path resolve that needs it. */
const pendingTopLevel = new WeakMap<DriveJmapSession, Promise<void>>();

export function expandJmapUrl(template: string, vars: Record<string, string>): string {
  return template.replace(/\{(\w+)\}/g, (_, key: string) => encodeURIComponent(vars[key] ?? ""));
}

export function maxSizeUploadError(fileName: string, maxBytes: number): Error {
  const mb = Math.round(maxBytes / 1_000_000);
  return new Error(`File "${fileName}" exceeds maxSizeUpload (${mb} MB).`);
}

function isVisibleDriveEntry(entry: WgwDriveDirectoryEntry): boolean {
  return !entry.name.trim().startsWith(".");
}

export function createDriveJmapClient(): JmapClient {
  return createWgwJmapClient();
}

export function resetDriveJmapSessionForTests(): void {
  cachedSession = null;
  cachedSessionOwner = null;
  pendingSession = null;
}

export async function driveJmapSession(): Promise<DriveJmapSession> {
  const owner = wgwSessionOwner();
  if (cachedSession && cachedSessionOwner === owner) return cachedSession;
  if (pendingSession?.owner === owner) return pendingSession.promise;
  const entry = { owner, promise: buildDriveJmapSession(owner) };
  pendingSession = entry;
  const clear = () => {
    if (pendingSession === entry) pendingSession = null;
  };
  entry.promise.then(clear, clear);
  return entry.promise;
}

async function buildDriveJmapSession(owner: string): Promise<DriveJmapSession> {
  const client = createDriveJmapClient();
  const session = await client.connect();
  if (!(FILENODE_CAPABILITY in session.capabilities)) {
    throw new UnexpectedApiResponseError("JMAP session does not advertise FileNode.");
  }
  const core = session.capabilities[CORE_CAPABILITY] as
    { maxSizeUpload?: number; maxCallsInRequest?: number; maxObjectsInGet?: number } | undefined;
  const accountId = client.primaryAccountId(FILENODE_CAPABILITY);
  const uploadCapabilities = readDriveUploadCapabilities(session, accountId);
  if (session.username) rememberDriveSessionCapabilities(session.username, uploadCapabilities);
  cachedSession = {
    client,
    fileNodes: new JmapFileNodesClient(client),
    cache: new JmapFileNodePathCache(),
    accountId,
    maxSizeUpload:
      typeof core?.maxSizeUpload === "number" ? core.maxSizeUpload : JMAP_MAX_SIZE_UPLOAD_DEFAULT,
    uploadCapabilities,
    quota: QUOTA_CAPABILITY in session.capabilities,
    treeKeyset: FILENODE_TREE_CAPABILITY in session.capabilities,
    shareFlags: FILENODE_SHARE_FLAGS_CAPABILITY in session.capabilities,
    maxCallsInRequest: positiveInt(core?.maxCallsInRequest, DEFAULT_MAX_CALLS_IN_REQUEST),
    maxObjectsInGet: positiveInt(core?.maxObjectsInGet, DEFAULT_MAX_OBJECTS_IN_GET),
    uploadUrl: session.uploadUrl,
    downloadUrl: session.downloadUrl,
    sharedRootPaths: new Set(),
    ...guestRoot(),
  };
  cachedSessionOwner = owner;
  return cachedSession;
}

export function fileNodeToDirectoryEntry(path: string, node: JmapFileNode): WgwDriveDirectoryEntry {
  const rights = node.myRights;
  const modified = typeof node.modified === "string" ? Date.parse(node.modified) : Number.NaN;
  return {
    type: node.nodeType === "directory" ? "dir" : "file",
    path,
    nodeId: node.id,
    name: node.name,
    size: node.size ?? 0,
    time: Number.isFinite(modified) ? Math.floor(modified / 1000) : 0,
    permissions: 0,
    ...(node.nodeType !== "directory" && typeof node.blobId === "string"
      ? { blobId: node.blobId }
      : {}),
    ...(node.contentHashPending === true ? { contentHashPending: true } : {}),
    ...tagsOf(node),
    ...shareFlagsOf(node),
    myRights: {
      mayView: rights?.mayRead !== false,
      mayComment: false,
      mayReview: false,
      mayEditContent: rights?.mayModifyContent === true,
      mayManageStructure:
        rights?.mayAddChildren === true || rights?.mayRename === true || rights?.mayDelete === true,
      mayShare: rights?.mayShare === true,
    },
  };
}

/** `tags` of a `FileNode/get` answer (#2402) as an entry field; none when it has no tags. */
function tagsOf(node: JmapFileNode): Pick<WgwDriveDirectoryEntry, "tags"> {
  const { tags } = node;
  if (!Array.isArray(tags)) return {};
  const labels = tags.filter((tag): tag is string => typeof tag === "string");
  return labels.length > 0 ? { tags: labels } : {};
}

/** `shareFlags` of a `FileNode/get` answer (#2063 S3) as entry fields; none without them. */
function shareFlagsOf(
  node: JmapFileNode,
): Pick<WgwDriveDirectoryEntry, "hasShares" | "hasPublicShare" | "hasTeamShare"> {
  const flags = node.shareFlags;
  if (!flags || typeof flags !== "object") return {};
  const { hasShares, hasPublicShare, hasTeamShare } = flags as Record<string, unknown>;
  return {
    hasShares: hasShares === true,
    hasPublicShare: hasPublicShare === true,
    hasTeamShare: hasTeamShare === true,
  };
}

/** The virtual path `FileNode/get` returned (#2063 S1), with a leading slash; null without it. */
export function fileNodeVirtualPath(node: JmapFileNode): string | null {
  const path = node.path;
  if (typeof path !== "string" || path.trim() === "") return null;
  return normalizePath(path);
}

export const DEFAULT_MAX_CALLS_IN_REQUEST = 32;
export const DEFAULT_MAX_OBJECTS_IN_GET = 500;

function positiveInt(value: unknown, fallback: number): number {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? Math.floor(number) : fallback;
}

function guestRoot(): { guestRootPath?: string } {
  const sharePath = wgwIsGuestSession() ? wgwGuestSharePath() : null;
  return sharePath ? { guestRootPath: normalizePath(sharePath) } : {};
}

/** The guest's shared folder is its account's only top-level node. */
async function loadGuestRoot(
  session: DriveJmapSession,
  root: string,
  signal?: AbortSignal,
): Promise<void> {
  if (session.cache.nodeIdForPath(root)) return;
  const got = await session.fileNodes.queryAndGetFileNodes(
    session.accountId,
    { isTopLevel: true },
    { signal },
  );
  const node = got.list[0];
  if (!node) return;
  session.cache.remember(root, node);
  session.sharedRootPaths.add(root);
}

async function ensureTopLevel(
  session: DriveJmapSession,
  username: string,
  signal?: AbortSignal,
): Promise<void> {
  if (session.guestRootPath) return loadGuestRoot(session, session.guestRootPath, signal);
  if (session.cache.nodeIdForPath(session.cache.homePath(username))) return;
  let pending = pendingTopLevel.get(session);
  if (!pending) {
    // Not tied to one caller's signal: every resolve that starts meanwhile joins it.
    const started: Promise<void> = session.fileNodes
      .queryAndGetFileNodes(session.accountId, { isTopLevel: true })
      .then((got) => {
        session.cache.rememberTopLevel(username, got.list);
      });
    pending = started;
    pendingTopLevel.set(session, started);
    const clear = () => {
      if (pendingTopLevel.get(session) === started) pendingTopLevel.delete(session);
    };
    started.then(clear, clear);
  }
  return withCallerSignal(pending, signal);
}

async function loadSharedRoots(session: DriveJmapSession, signal?: AbortSignal): Promise<void> {
  // A guest has no shared-with-me list (members only); its root is the share.
  if (session.guestRootPath) return loadGuestRoot(session, session.guestRootPath, signal);
  const rows = await fetchDriveSharedWithMe({ signal });
  session.sharedRootPaths.clear();
  const pathById = new Map<string, string>();
  for (const row of rows) {
    if (row.fileNodeId) pathById.set(row.fileNodeId, normalizePath(row.share.path));
  }
  for (const [id, path] of await collaboratorProjectFolders()) pathById.set(id, path);
  if (pathById.size === 0) return;
  const got = await session.fileNodes.getFileNodes(session.accountId, [...pathById.keys()], {
    signal,
  });
  for (const node of got.list) {
    const path = pathById.get(node.id);
    if (!path) continue;
    session.cache.remember(path, node);
    session.sharedRootPaths.add(path);
  }
}

function longestSharedRoot(session: DriveJmapSession, target: string): string | null {
  let best: string | null = null;
  for (const root of session.sharedRootPaths) {
    if (
      (target === root || target.startsWith(`${root}/`)) &&
      (!best || root.length > best.length)
    ) {
      best = root;
    }
  }
  return best;
}

export async function resolveFileNodeId(
  session: DriveJmapSession,
  path: string,
  username: string,
  signal?: AbortSignal,
): Promise<string> {
  const normalized = normalizePath(path);
  const home = session.cache.homePath(username);
  const target = normalized === "/" || normalized === "/users" ? home : normalized;
  const cachedId = session.cache.nodeIdForPath(target);
  if (cachedId) return cachedId;

  await ensureTopLevel(session, username, signal);
  const afterRoots = session.cache.nodeIdForPath(target);
  if (afterRoots) return afterRoots;

  const parts = target.split("/").filter(Boolean);
  let prefix: string;
  let rest: string[];
  if (parts[0] === "users" && parts[1] === username) {
    prefix = home;
    rest = parts.slice(2);
  } else if (
    parts[0] === "groups" &&
    parts[1] &&
    session.cache.nodeIdForPath(`/groups/${parts[1]}`)
  ) {
    prefix = `/groups/${parts[1]}`;
    rest = parts.slice(2);
  } else {
    let root = longestSharedRoot(session, target);
    if (!root || !session.cache.nodeIdForPath(root)) {
      await loadSharedRoots(session, signal);
      root = longestSharedRoot(session, target);
    }
    if (!root || !session.cache.nodeIdForPath(root)) {
      throw new UnsupportedDrivePathError(normalized);
    }
    prefix = root;
    rest = target.slice(root.length).split("/").filter(Boolean);
  }

  let parentId = session.cache.nodeIdForPath(prefix);
  if (!parentId) throw new FileNodeRootUnavailableError(prefix);
  let current = prefix;
  for (const name of rest) {
    const got = await session.fileNodes.queryAndGetFileNodes(
      session.accountId,
      { parentId, name },
      { signal },
    );
    const node = got.list[0];
    if (!node) throw new FileNodeNotFoundError(`${current}/${name}`);
    current = `${current}/${name}`;
    session.cache.remember(current, node);
    parentId = node.id;
  }
  return parentId;
}

export async function listFileNodeEntries(
  session: DriveJmapSession,
  dir: string,
  username: string,
  opts?: { includeHidden?: boolean; signal?: AbortSignal },
): Promise<WgwDriveDirectoryEntry[]> {
  const normalized = normalizePath(dir);

  if (normalized === "/groups") {
    const got = await session.fileNodes.queryAndGetFileNodes(
      session.accountId,
      { isTopLevel: true },
      { signal: opts?.signal },
    );
    const home = session.cache.homePath(username);
    const remembered = session.cache.rememberTopLevel(username, got.list);
    const entries = remembered
      .filter((row) => row.path !== home)
      .map((row) => fileNodeToDirectoryEntry(row.path, row.node));
    return opts?.includeHidden ? entries : entries.filter(isVisibleDriveEntry);
  }

  const parentId = await resolveFileNodeId(session, normalized, username, opts?.signal);
  const location =
    normalized === "/" || normalized === "/users" ? session.cache.homePath(username) : normalized;
  const got = await session.fileNodes.queryAndGetFileNodes(
    session.accountId,
    { parentId },
    { signal: opts?.signal },
  );
  const remembered = session.cache.rememberChildren(location, got.list);
  const entries = remembered.map((row) => fileNodeToDirectoryEntry(row.path, row.node));
  return opts?.includeHidden ? entries : entries.filter(isVisibleDriveEntry);
}

export async function fetchSignedInDriveState(
  dir: string,
  opts?: { signal?: AbortSignal },
): Promise<DriveUIData> {
  const session = await driveJmapSession();
  const user = await fetchDriveUser(opts);
  const userRoot = normalizePath(`/users/${user.username}`);
  const requested = normalizePath(dir);
  const targetDir = requested === "/" || requested === "/users" ? userRoot : requested;
  const files = await listFileNodeEntries(session, targetDir, user.username, {
    signal: opts?.signal,
  });
  const directory = { location: targetDir, files };

  if (normalizePath(directory.location) === userRoot) {
    try {
      const groupFolders = await listFileNodeEntries(session, "/groups", user.username, {
        signal: opts?.signal,
      });
      const existing = new Set(directory.files.map((entry) => normalizePath(entry.path)));
      const extra = groupFolders.filter(
        (entry) => entry.type === "dir" && !existing.has(normalizePath(entry.path)),
      );
      return {
        user,
        cwd: directory.location,
        directory: { ...directory, files: [...directory.files, ...extra] },
      };
    } catch {
      // Group merge is additive only.
    }
  }

  return { user, cwd: directory.location, directory };
}

async function setIgnoringAlreadyExists(
  session: DriveJmapSession,
  args: Parameters<JmapFileNodesClient["setFileNodes"]>[0],
  signal?: AbortSignal,
): Promise<void> {
  try {
    await session.fileNodes.setFileNodes(args, { signal });
  } catch (error) {
    if (error instanceof JmapSetItemError && error.setError.type === "alreadyExists") return;
    throw error;
  }
}

export async function uploadJmapBlob(
  session: DriveJmapSession,
  contents: Blob,
  mediaType: string,
  signal?: AbortSignal,
): Promise<string> {
  const url = expandJmapUrl(session.uploadUrl, { accountId: session.accountId });
  const res = await wgwFetch(toApiRelativePath(url), {
    method: "POST",
    headers: { "Content-Type": mediaType || "application/octet-stream" },
    body: contents,
    signal,
    noResponseTimeout: true,
  });
  if (!res.ok) {
    throw new DriveTransportError(`POST /jmap/upload failed (${res.status})`, res.status);
  }
  const payload = (await res.json()) as { blobId?: string };
  if (!payload.blobId) throw new UnexpectedApiResponseError("JMAP upload returned no blobId");
  return payload.blobId;
}

/** The FileNode at `path` with its `blobId` (from the path cache, else `FileNode/get`). */
export async function resolveDownloadableFileNode(
  session: DriveJmapSession,
  path: string,
  username: string,
  signal?: AbortSignal,
): Promise<JmapFileNode & { blobId: string }> {
  const nodeId = await resolveFileNodeId(session, path, username, signal);
  let node = session.cache.node(nodeId);
  if (!node?.blobId) {
    const got = await session.fileNodes.getFileNodes(session.accountId, [nodeId], { signal });
    node = got.list[0];
    if (node) session.cache.remember(path, node);
  }
  if (!node?.blobId) throw new UnexpectedApiResponseError(`FileNode has no blobId: ${path}`);
  return node as JmapFileNode & { blobId: string };
}

/**
 * Reads a file into memory, for previews and opening a file. Above
 * {@link DRIVE_READ_BLOB_MAX_BYTES} it refuses before fetching: a download
 * goes through a ticket (`downloadFileNodeWithTicket`) instead.
 */
export async function downloadFileNodeBlob(
  session: DriveJmapSession,
  path: string,
  username: string,
  signal?: AbortSignal,
): Promise<Blob> {
  const node = await resolveDownloadableFileNode(session, path, username, signal);
  const name = node.name || parentAndName(path).from || "download";
  if (typeof node.size === "number" && node.size > DRIVE_READ_BLOB_MAX_BYTES) {
    throw new DriveFileTooLargeToOpenError(name, node.size);
  }
  const url = expandJmapUrl(session.downloadUrl, {
    accountId: session.accountId,
    blobId: node.blobId,
    name,
    type: node.type || "application/octet-stream",
  });
  const res = await wgwFetch(toApiRelativePath(url), { signal });
  if (!res.ok) {
    throw new DriveTransportError(`GET /jmap/download failed (${res.status})`, res.status);
  }
  return res.blob();
}

function emptyState(cwd: string): DriveUIData {
  return {
    user: { username: "", name: "", role: "user", roots: [] },
    cwd,
    directory: { location: cwd, files: [] },
  };
}

export async function createFileNodeFolder(
  parent: string,
  name: string,
  opts: DriveMutationOpts | undefined,
  cwd: string,
): Promise<DriveUIData> {
  const session = await driveJmapSession();
  const user = await fetchDriveUser(opts);
  const parentId = await resolveFileNodeId(session, parent, user.username, opts?.signal);
  const created = await (async () => {
    try {
      return await session.fileNodes.setFileNodes(
        { accountId: session.accountId, create: { d0: { parentId, name } } },
        { signal: opts?.signal },
      );
    } catch (error) {
      if (error instanceof JmapSetItemError && error.setError.type === "alreadyExists") return null;
      throw error;
    }
  })();
  const node = created?.created?.d0;
  if (node?.id) {
    session.cache.remember(parent === "/" ? `/${name}` : `${normalizePath(parent)}/${name}`, {
      ...node,
      id: node.id,
      parentId: node.parentId ?? parentId,
      nodeType: node.nodeType ?? "directory",
      blobId: node.blobId ?? null,
      name: node.name ?? name,
      size: node.size ?? null,
      type: node.type ?? null,
    });
  }
  if (opts?.refreshState === false) return emptyState(cwd);
  return fetchSignedInDriveState(cwd, opts);
}

export async function createFileNodeFile(
  parent: string,
  name: string,
  opts: DriveMutationOpts | undefined,
  cwd: string,
): Promise<DriveUIData> {
  const session = await driveJmapSession();
  const user = await fetchDriveUser(opts);
  const parentId = await resolveFileNodeId(session, parent, user.username, opts?.signal);
  const blobId = await uploadJmapBlob(
    session,
    new Blob([]),
    "application/octet-stream",
    opts?.signal,
  );
  await setIgnoringAlreadyExists(
    session,
    { accountId: session.accountId, create: { f0: { parentId, name, blobId } } },
    opts?.signal,
  );
  if (opts?.refreshState === false) return emptyState(cwd);
  return fetchSignedInDriveState(cwd, opts);
}

export async function renameFileNode(
  fromPath: string,
  destination: string,
  toName: string,
  opts: DriveMutationOpts | undefined,
  cwd: string,
): Promise<DriveUIData> {
  const session = await driveJmapSession();
  const user = await fetchDriveUser(opts);
  const nodeId = await resolveFileNodeId(session, fromPath, user.username, opts?.signal);
  const destParent = normalizePath(destination);
  const currentParent = parentAndName(fromPath).destination;
  const patch: Record<string, unknown> = {};
  if (toName !== parentAndName(fromPath).from) patch.name = toName;
  if (destParent !== currentParent) {
    patch.parentId = await resolveFileNodeId(session, destParent, user.username, opts?.signal);
  }
  if (Object.keys(patch).length > 0) {
    await session.fileNodes.setFileNodes(
      { accountId: session.accountId, update: { [nodeId]: patch } },
      { signal: opts?.signal },
    );
  }
  const nextPath = destParent === "/" ? `/${toName}` : `${destParent}/${toName}`;
  session.cache.movePath(fromPath, nextPath);
  if (opts?.refreshState === false) return emptyState(cwd);
  return fetchSignedInDriveState(cwd, opts);
}

export async function destroyFileNodes(
  paths: string[],
  opts: DriveMutationOpts | undefined,
  cwd: string,
): Promise<DriveUIData> {
  const session = await driveJmapSession();
  const user = await fetchDriveUser(opts);
  const ids: string[] = [];
  for (const path of paths) {
    ids.push(await resolveFileNodeId(session, path, user.username, opts?.signal));
  }
  await session.fileNodes.setFileNodes(
    { accountId: session.accountId, destroy: ids, onDestroyRemoveChildren: true },
    { signal: opts?.signal },
  );
  for (const path of paths) session.cache.forgetSubtree(path);
  if (opts?.refreshState === false) return emptyState(cwd);
  return fetchSignedInDriveState(cwd, opts);
}

export async function uploadFileNodes(
  targetCwd: string,
  files: File[],
  opts: (DriveMutationOpts & { onProgress?: (progress: DriveUploadProgress) => void }) | undefined,
): Promise<DriveUIData> {
  const session = await driveJmapSession();
  const user = await fetchDriveUser(opts);
  const parentId = await resolveFileNodeId(session, targetCwd, user.username, opts?.signal);
  const totalBytes = files.reduce((sum, file) => sum + file.size, 0);
  let uploadedBytes = 0;
  let filesCompleted = 0;
  const publish = (currentFileName: string) => {
    opts?.onProgress?.({
      uploadedBytes,
      totalBytes,
      uploadedChunks: filesCompleted,
      totalChunks: files.length,
      currentFileName,
      filesCompleted,
      filesTotal: files.length,
    });
  };
  publish(files[0]?.name ?? "");

  for (const file of files) {
    if (file.size > session.maxSizeUpload) {
      throw maxSizeUploadError(file.name, session.maxSizeUpload);
    }
    const blobId = await uploadJmapBlob(
      session,
      file,
      file.type || "application/octet-stream",
      opts?.signal,
    );
    const existing = await session.fileNodes.queryAndGetFileNodes(
      session.accountId,
      { parentId, name: file.name },
      { signal: opts?.signal },
    );
    const existingNode = existing.list[0];
    if (existingNode && existingNode.nodeType !== "directory") {
      await session.fileNodes.setFileNodes(
        { accountId: session.accountId, update: { [existingNode.id]: { blobId } } },
        { signal: opts?.signal },
      );
    } else {
      await session.fileNodes.setFileNodes(
        {
          accountId: session.accountId,
          create: { f0: { parentId, name: file.name, blobId } },
        },
        { signal: opts?.signal },
      );
    }
    uploadedBytes += file.size;
    filesCompleted += 1;
    publish(file.name);
  }

  return fetchSignedInDriveState(targetCwd, opts);
}

export async function listFileNodeEntriesByPaths(
  paths: string[],
  opts?: { signal?: AbortSignal; username?: string },
): Promise<WgwDriveDirectoryEntry[]> {
  const session = await driveJmapSession();
  const username = opts?.username ?? (await fetchDriveUser(opts)).username;
  const normalized = Array.from(
    new Set(
      paths.map((path) => normalizePath(path)).filter((path) => path !== "/" && path.length > 1),
    ),
  );
  if (normalized.length === 0) return [];

  const parentDirs = Array.from(new Set(normalized.map((path) => parentAndName(path).destination)));
  const entriesByPath = new Map<string, WgwDriveDirectoryEntry>();
  await Promise.all(
    parentDirs.map(async (dir) => {
      try {
        const listing = await listFileNodeEntries(session, dir, username, {
          signal: opts?.signal,
        });
        for (const entry of listing) entriesByPath.set(normalizePath(entry.path), entry);
      } catch {
        // Skip unreadable parents; keep partial results (starred list).
      }
    }),
  );
  const missing = normalized.filter((path) => !entriesByPath.has(path));
  if (missing.length > 0) await addSharedRootEntries(session, missing, entriesByPath, opts?.signal);
  return normalized
    .map((path) => entriesByPath.get(path))
    .filter((entry): entry is WgwDriveDirectoryEntry => !!entry);
}

/**
 * An item shared with the caller sits in the owner's folder, which the caller
 * cannot list. Resolve such a path from the shared-with-me roots instead.
 */
async function addSharedRootEntries(
  session: DriveJmapSession,
  paths: readonly string[],
  into: Map<string, WgwDriveDirectoryEntry>,
  signal?: AbortSignal,
): Promise<void> {
  try {
    await loadSharedRoots(session, signal);
  } catch {
    return;
  }
  for (const path of paths) {
    const node = session.sharedRootPaths.has(path) ? session.cache.nodeAtPath(path) : undefined;
    if (node) into.set(path, fileNodeToDirectoryEntry(path, node));
  }
}
