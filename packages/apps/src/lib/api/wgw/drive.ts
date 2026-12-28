import { apiErrorText } from "@/lib/api/wgw/error-text";
import { WgwGuestSessionMissingError } from "@/lib/api/wgw/guest-session-missing-error";
import { WgwRequestError } from "@/lib/api/wgw/request-error";
import {
  downloadFileNodeWithTicket,
  downloadFolderAsZipWithTicket,
  downloadSelectionAsZipWithTicket,
  downloadGuestFileWithTicket,
} from "@/lib/api/wgw/drive-download-ticket";
import {
  wgwFetch,
  wgwFetchPrincipal,
  wgwGuestSharePath,
  wgwIsGuestSession,
  wgwReadJson,
  wgwSignedInUsername,
} from "@/lib/api/wgw/http";
import { createTabSharedRead, TAB_READ_KEEP_MS } from "@/lib/api/wgw/tab-shared-read";
import type {
  WgwDriveDirectoryEntry,
  WgwDriveSearchResponse,
  WgwDriveListingResponse,
  WgwDriveRestEntry,
  WgwDriveStarsResponse,
  WgwDriveUserData,
} from "@/lib/api/wgw/types";
import type { DriveAPIOperations, DriveAppBootstrap, DriveUIData } from "@/lib/files/drive-types";

import { parentAndName, normalizeApiVirtualPath as normalizePath } from "@/lib/files/api-path";
import { DRIVE_READ_BLOB_MAX_BYTES, readResponseBlobWithin } from "@/lib/files/read-blob-limit";
import { isShareTargetFile } from "@/lib/files/drive-path-utils";
import { isExternalAccount } from "@/lib/api/wgw/external-account";
import { setFileNodesTags, setFileNodeTags } from "@/lib/api/wgw/drive-jmap-tags";
import { wakeAfterWrite } from "@/lib/live/wake/wake-after-write";
import { drivePathWakeTargets } from "@/lib/live/wake/wake-targets";
import { fetchWgwUnifiedSearch } from "@/lib/api/wgw/search";
import {
  createFileNodeFile,
  createFileNodeFolder,
  destroyFileNodes,
  downloadFileNodeBlob,
  driveJmapSession,
  fetchDriveUser,
  fetchSignedInDriveState,
  listFileNodeEntries,
  listFileNodeEntriesByPaths,
  renameFileNode,
  uploadFileNodes,
} from "@/lib/api/wgw/drive-jmap";

function pathQuery(path: string): string {
  return `path=${encodeURIComponent(normalizePath(path))}`;
}

/** `GET /files/starred`: the Drive list, its sidebar and the offline outbox ask together on open. */
const starredRead = createTabSharedRead<string[]>({
  load: async () => {
    const res = await wgwFetch("/files/starred", { method: "GET" });
    if (!res.ok) throw new WgwRequestError(`GET /files/starred failed (${res.status})`, res.status);
    const payload = (await wgwReadJson(res)) as WgwDriveStarsResponse;
    return payload.list ?? [];
  },
  identity: () => wgwSignedInUsername() ?? "",
  keepMs: TAB_READ_KEEP_MS,
  dropOnPush: true,
});

/** Drive `POST|DELETE /files/star` — used by Drive and Notes (Docs-identical). */
export async function setDriveFileStar(
  path: string,
  starred: boolean,
  opts?: { signal?: AbortSignal },
): Promise<void> {
  const target = `/files/star?${pathQuery(path)}`;
  await starredRead.afterWrite(async () => {
    if (starred) {
      await postJson(target, {}, opts);
      return;
    }
    const res = await wgwFetch(target, { method: "DELETE", signal: opts?.signal });
    if (!res.ok) throw new WgwRequestError(`DELETE /files/star failed (${res.status})`, res.status);
  });
}

function isVisibleDriveEntry(entry: WgwDriveDirectoryEntry): boolean {
  return !entry.name.trim().startsWith(".");
}

/** Storage keys under a dot folder (`.Trash`, app data) never show in All Files. */
function isHiddenStorageKey(sourceKey: string): boolean {
  return sourceKey.split("/").some((segment) => segment.startsWith("."));
}

/**
 * All Files: one page of the search index's files across every drive the
 * viewer can read, resolved to the same entries a folder listing returns.
 */
async function listAllDriveFiles(
  input: { cursor?: string | null; limit: number },
  opts?: { signal?: AbortSignal },
): Promise<{ entries: WgwDriveDirectoryEntry[]; nextCursor: string | null }> {
  // Asked next to the search, but a failed search still surfaces first.
  const userRequest = fetchDriveUser(opts);
  userRequest.catch(() => undefined);
  const page = await fetchWgwUnifiedSearch({
    sources: ["file"],
    cursor: input.cursor ?? null,
    limit: input.limit,
    signal: opts?.signal,
  });
  const paths = page.results
    .filter((result) => result.category !== "folder" && !isHiddenStorageKey(result.sourceKey))
    .map((result) => `/${result.sourceKey.replace(/^\/+/, "")}`);
  const entries =
    paths.length > 0
      ? await listFileNodeEntriesByPaths(paths, {
          signal: opts?.signal,
          username: (await userRequest).username,
        })
      : [];
  return {
    entries: entries.filter((entry) => entry.type !== "dir" && isVisibleDriveEntry(entry)),
    // The index pages over every result, folders included.
    nextCursor: page.nextCursor,
  };
}

async function fetchListing(dir: string, opts?: { signal?: AbortSignal }) {
  const res = await wgwFetch(`/files/children?${pathQuery(dir)}`, { signal: opts?.signal });
  if (!res.ok) throw new WgwRequestError(`GET /files/children failed (${res.status})`, res.status);
  const payload = (await wgwReadJson(res)) as WgwDriveListingResponse;
  return {
    location: payload.location,
    files: payload.list.map(driveEntryFromRest).filter(isVisibleDriveEntry),
  };
}

async function fetchAllDirectoryEntries(dir: string, opts?: { signal?: AbortSignal }) {
  const res = await wgwFetch(`/files/children?${pathQuery(dir)}`, { signal: opts?.signal });
  if (!res.ok) throw new WgwRequestError(`GET /files/children failed (${res.status})`, res.status);
  const payload = (await wgwReadJson(res)) as WgwDriveListingResponse;
  return payload.list.map(driveEntryFromRest);
}

/** Unix seconds from an ISO `modifiedAt`; the deprecated `time` when it does not parse. */
export function secondsFromModifiedAt(modifiedAt: unknown, time: number | undefined): number {
  const ms = typeof modifiedAt === "string" ? Date.parse(modifiedAt) : Number.NaN;
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : (time ?? 0);
}

/**
 * A REST listing row in the app's shape: `time` comes from the ISO `modifiedAt`
 * (#3137). A row without it (an older server, the mock API) keeps its `time`.
 */
export function driveEntryFromRest(entry: WgwDriveRestEntry): WgwDriveDirectoryEntry {
  const { modifiedAt, ...rest } = entry;
  return { ...rest, time: secondsFromModifiedAt(modifiedAt, rest.time) };
}

function guestShareOwnerUsername(sharePath: string): string {
  const normalized = normalizePath(sharePath);
  const match = normalized.match(/^\/users\/([^/]+)/);
  return match?.[1] ?? "guest";
}

/** Folder shares list the share root; file shares list the parent (single-file fallback). */
function guestShareListingPath(sharePath: string): string {
  const normalized = normalizePath(sharePath);
  if (!isShareTargetFile(normalized)) {
    return normalized;
  }
  const { destination } = parentAndName(normalized);
  return destination === "/" ? normalized : destination;
}

async function fetchGuestState(dir: string, opts?: { signal?: AbortSignal }): Promise<DriveUIData> {
  const sharePath = wgwGuestSharePath();
  const requested = normalizePath(dir);
  const listingRoot = sharePath ? guestShareListingPath(sharePath) : requested;
  const targetDir = requested === "/" || requested === "/users" ? listingRoot : requested;
  return fetchGuestDriveState(sharePath ?? targetDir, opts, targetDir);
}

/**
 * Guest share sessions do not call `/files/context`. Fabricate DriveUIData.user for
 * local shell state. OpenAPI DriveUserData only allows role "user" and roots
 * `/users`|`/groups`; guest bootstrap uses a share-scoped root path instead.
 */
function guestDriveUser(username: string, rootPath: string): WgwDriveUserData {
  return {
    username,
    name: "",
    role: "guest",
    roots: [rootPath],
  } as unknown as WgwDriveUserData;
}

async function fetchGuestDriveState(
  sharePath: string,
  opts?: { signal?: AbortSignal },
  listingOverride?: string,
): Promise<DriveUIData> {
  const normalized = normalizePath(sharePath);
  const ownerUsername = guestShareOwnerUsername(normalized);
  const listingPath = listingOverride ?? guestShareListingPath(normalized);

  try {
    const directory = await fetchListing(listingPath, opts);
    return {
      user: guestDriveUser(ownerUsername, listingPath),
      cwd: directory.location,
      directory,
    };
  } catch (error) {
    const { destination, from } = parentAndName(normalized);
    if (!from || destination === normalized || !isShareTargetFile(normalized)) {
      throw error;
    }

    // File shares often cannot list the parent directory. Only fabricate a single-file
    // listing when the guest can still read the shared file (session not revoked).
    const contentRes = await wgwFetch(`/files/content?${pathQuery(normalized)}`, {
      method: "HEAD",
      signal: opts?.signal,
    });
    if (!contentRes.ok) {
      throw error;
    }

    return {
      user: guestDriveUser(ownerUsername, destination),
      cwd: destination,
      directory: {
        location: destination,
        files: [
          {
            type: "file",
            path: normalized,
            name: from,
            size: 0,
            time: 0,
            permissions: 0,
            myRights: {
              mayView: true,
              mayComment: false,
              mayReview: false,
              mayEditContent: false,
              mayManageStructure: false,
              mayShare: false,
            },
          },
        ],
      },
    };
  }
}

export async function fetchDriveLiveBootstrap(): Promise<DriveAppBootstrap> {
  const session = await wgwFetchPrincipal();

  if (wgwIsGuestSession()) {
    const sharePath = wgwGuestSharePath();
    if (!sharePath) {
      throw new WgwGuestSessionMissingError(
        "Share session is missing path context. Open the link again.",
      );
    }
    const driveState = await fetchGuestDriveState(sharePath);
    return { session, data: driveState };
  }

  if (isExternalAccount()) {
    // No personal root (the API refuses it): Drive opens on Shared with me (Epic #2840).
    const user = await fetchDriveUser();
    return { session, data: { user, cwd: "/", directory: { location: "/", files: [] } } };
  }

  const driveState = await fetchSignedInDriveState("/");
  return { session, data: driveState };
}

function isDuplicateItemError(message: string | undefined): boolean {
  if (!message) return false;
  const normalized = message.toLowerCase();
  return normalized.includes("already exists");
}

async function postJson(path: string, body: object, opts?: { signal?: AbortSignal }) {
  const res = await wgwFetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: opts?.signal,
  });
  if (res.ok) return;
  if (res.status === 400) {
    try {
      if (isDuplicateItemError(apiErrorText(await wgwReadJson(res)) ?? undefined)) return;
    } catch {
      // fall through
    }
  }
  throw new WgwRequestError(`POST ${path} failed (${res.status})`, res.status);
}

function createSharedDriveOperations(): Pick<
  DriveAPIOperations,
  "search" | "listStars" | "setStar"
> {
  return {
    async search(query, opts) {
      // The server answers at most 100 matches a page; follow `nextCursor` until `limit` is met.
      const want = Math.max(1, opts?.limit ?? 100);
      const found: WgwDriveDirectoryEntry[] = [];
      let cursor: string | null = null;
      do {
        const params = new URLSearchParams();
        params.set("search", query.trim());
        params.set("limit", String(Math.min(100, want - found.length)));
        if (cursor) params.set("cursor", cursor);
        const res = await wgwFetch(`/files?${params.toString()}`, { signal: opts?.signal });
        if (!res.ok)
          throw new WgwRequestError(`GET /files?search= failed (${res.status})`, res.status);
        const payload = (await wgwReadJson(res)) as WgwDriveSearchResponse;
        found.push(...payload.list.map(driveEntryFromRest).filter(isVisibleDriveEntry));
        cursor = payload.nextCursor ?? null;
      } while (cursor && found.length < want);
      return found;
    },
    async listStars(opts) {
      return [...(await starredRead.read(opts))];
    },
    async setStar(input, opts) {
      await setDriveFileStar(input.path, input.starred, opts);
    },
  };
}

/**
 * Guests cannot upload yet: they will use the same upload queue and JMAP path
 * as signed-in users (Epic #1499). Until then the Drive UI offers no upload
 * to guests, and these operations refuse before any request is sent.
 */
export const GUEST_UPLOAD_UNAVAILABLE = "Uploading is not available for guests yet.";

/**
 * Guests have no write path for folders and files yet: JMAP `FileNode/set`
 * is for signed-in users only (#1712). Until then the Drive UI offers no new
 * folder, new file, rename, move or delete to guests, and these operations
 * refuse before any request is sent.
 */
export const GUEST_STRUCTURE_UNAVAILABLE =
  "Changing folders and files is not available for guests yet.";

/**
 * Guests list over REST `/files/children`, which has no FileNode id.
 * Offline sync never runs for a guest (`useDriveAPI` skips that session),
 * so this route leaves `nodeId` empty instead of growing a guest cache.
 */
/** After a Drive write: wake the Team or Project rooms of every path it touched (#2983). */
function wakeDrivePaths<T>(paths: readonly string[], result: T): T {
  wakeAfterWrite(paths.flatMap((path) => drivePathWakeTargets(path)));
  return result;
}

function createGuestWgwDriveOperations(initialCwd: string): DriveAPIOperations {
  let cwd = normalizePath(initialCwd);
  const shared = createSharedDriveOperations();

  return {
    ...shared,
    async search() {
      return [];
    },
    async listStars() {
      return [];
    },
    async setStar() {
      // Stars are signed-in only (`wgw.role:user`).
    },
    async refreshState(opts) {
      const state = await fetchGuestState(cwd, opts);
      cwd = state.cwd;
      return state;
    },
    async changeDir(to, opts) {
      cwd = normalizePath(to);
      return fetchGuestState(cwd, opts);
    },
    async listDirectory(at, opts) {
      return fetchGuestState(normalizePath(at), opts);
    },
    async listAllDirectoryEntries(at, opts) {
      return fetchAllDirectoryEntries(normalizePath(at), opts);
    },
    async createFolder() {
      throw new Error(GUEST_STRUCTURE_UNAVAILABLE);
    },
    async createFile() {
      throw new Error(GUEST_STRUCTURE_UNAVAILABLE);
    },
    async renameItem() {
      throw new Error(GUEST_STRUCTURE_UNAVAILABLE);
    },
    async deleteItems() {
      throw new Error(GUEST_STRUCTURE_UNAVAILABLE);
    },
    async downloadFile(path, opts) {
      await downloadGuestFileWithTicket(path, opts?.signal);
    },
    async readFileBlob(path, opts) {
      const res = await wgwFetch(`/files/content?${pathQuery(path)}`, { signal: opts?.signal });
      if (!res.ok)
        throw new WgwRequestError(`GET /files/content failed (${res.status})`, res.status);
      const name = parentAndName(path).from || "download";
      return readResponseBlobWithin(res, DRIVE_READ_BLOB_MAX_BYTES, name);
    },
    async checkUploadReady() {
      throw new Error(GUEST_UPLOAD_UNAVAILABLE);
    },
    async listEntriesByPaths(paths, opts) {
      const normalized = Array.from(
        new Set(
          paths
            .map((path) => normalizePath(path))
            .filter((path) => path !== "/" && path.length > 1),
        ),
      );
      if (normalized.length === 0) return [];

      const parentDirs = Array.from(
        new Set(normalized.map((path) => parentAndName(path).destination)),
      );
      const entriesByPath = new Map<string, WgwDriveDirectoryEntry>();

      await Promise.all(
        parentDirs.map(async (dir) => {
          try {
            const listing = await fetchListing(dir, opts);
            for (const entry of listing.files) {
              entriesByPath.set(normalizePath(entry.path), entry);
            }
          } catch {
            // Skip directories we cannot read; keep partial starred results.
          }
        }),
      );

      return normalized
        .map((path) => entriesByPath.get(path))
        .filter((entry): entry is WgwDriveDirectoryEntry => !!entry);
    },
    async uploadFiles() {
      throw new Error(GUEST_UPLOAD_UNAVAILABLE);
    },
  };
}

function createSignedInWgwDriveOperations(initialCwd: string): DriveAPIOperations {
  let cwd = normalizePath(initialCwd);
  const shared = createSharedDriveOperations();
  // The signed-in user does not change while these operations live: one
  // `GET /files/context` for every blob read, not one per preview.
  let userRequest: Promise<WgwDriveUserData> | null = null;
  const driveUser = (): Promise<WgwDriveUserData> => {
    userRequest ??= fetchDriveUser().catch((error: unknown) => {
      userRequest = null;
      throw error;
    });
    return userRequest;
  };

  return {
    ...shared,
    async listAllFiles(input, opts) {
      return listAllDriveFiles(input, opts);
    },
    async refreshState(opts) {
      const state = await fetchSignedInDriveState(cwd, opts);
      cwd = state.cwd;
      return state;
    },
    async changeDir(to, opts) {
      cwd = normalizePath(to);
      return fetchSignedInDriveState(cwd, opts);
    },
    async listDirectory(at, opts) {
      return fetchSignedInDriveState(normalizePath(at), opts);
    },
    async listAllDirectoryEntries(at, opts) {
      const session = await driveJmapSession();
      const user = await fetchDriveUser(opts);
      return listFileNodeEntries(session, normalizePath(at), user.username, {
        includeHidden: true,
        signal: opts?.signal,
      });
    },
    async createFolder(input, opts) {
      const at = normalizePath(input.cwd);
      return wakeDrivePaths([at], await createFileNodeFolder(at, input.name.trim(), opts, cwd));
    },
    async createFile(input, opts) {
      const at = normalizePath(input.cwd);
      return wakeDrivePaths([at], await createFileNodeFile(at, input.name.trim(), opts, cwd));
    },
    async renameItem(input, opts) {
      const fromPath = input.from.includes("/")
        ? normalizePath(input.from)
        : (() => {
            const parent = normalizePath(input.destination);
            return parent === "/" ? `/${input.from}` : `${parent}/${input.from}`;
          })();
      const destination = normalizePath(input.destination);
      return wakeDrivePaths(
        [fromPath, destination],
        await renameFileNode(fromPath, destination, input.to, opts, cwd),
      );
    },
    async setTags(input, opts) {
      const { path, ...delta } = input;
      const at = normalizePath(path);
      return wakeDrivePaths([at], await setFileNodeTags(at, delta, opts));
    },
    async setTagsBulk(input, opts) {
      const { items, ...delta } = input;
      const normalized = items.map((item) => ({ ...item, path: normalizePath(item.path) }));
      return wakeDrivePaths(
        normalized.map((item) => item.path),
        await setFileNodesTags(normalized, delta, opts),
      );
    },
    async deleteItems(paths, opts) {
      const normalized = paths.map((path) => normalizePath(path));
      return wakeDrivePaths(normalized, await destroyFileNodes(normalized, opts, cwd));
    },
    async downloadFile(path, opts) {
      // A ticket, downloaded natively: the file streams to disk, never into a Blob.
      const session = await driveJmapSession();
      const user = await driveUser();
      await downloadFileNodeWithTicket(session, normalizePath(path), user.username, opts?.signal);
    },
    async downloadFolder(path, opts) {
      // The server streams the zip; the browser saves it natively.
      const session = await driveJmapSession();
      const user = await driveUser();
      await downloadFolderAsZipWithTicket(
        session,
        normalizePath(path),
        user.username,
        opts?.signal,
      );
    },
    async downloadSelection(paths, name, opts) {
      // Several selected items: one zip the server streams, saved natively.
      const session = await driveJmapSession();
      const user = await driveUser();
      await downloadSelectionAsZipWithTicket(
        session,
        paths.map((path) => normalizePath(path)),
        name,
        user.username,
        opts?.signal,
      );
    },
    async readFileBlob(path, opts) {
      const session = await driveJmapSession();
      const user = await driveUser();
      return downloadFileNodeBlob(session, normalizePath(path), user.username, opts?.signal);
    },
    async checkUploadReady() {
      await driveJmapSession();
    },
    async listEntriesByPaths(paths, opts) {
      return listFileNodeEntriesByPaths(paths, opts);
    },
    async uploadFiles(input, opts) {
      const at = normalizePath(input.cwd);
      const state = await uploadFileNodes(at, input.files, opts);
      cwd = normalizePath(state.cwd);
      return wakeDrivePaths([at], state);
    },
  };
}

export function createWgwDriveOperations(initialCwd = "/"): DriveAPIOperations {
  if (wgwIsGuestSession()) {
    return createGuestWgwDriveOperations(initialCwd);
  }
  return createSignedInWgwDriveOperations(initialCwd);
}

export { parentAndName, pathFromDirectoryEntry } from "@/lib/files/api-path";
export { resetDriveJmapSessionForTests } from "@/lib/api/wgw/drive-jmap";
