import type { DriveFile } from "@/lib/files/drive-models";
import type {
  DriveAPIOperations,
  DriveShareOperations,
  DriveUIData,
} from "@/lib/files/drive-types";
import {
  driveFileFromEntry,
  driveFileFromSharedWithMeEntry,
} from "@/drive-core/src/drive-file-utils";
import type { DriveSharedWithMeEntry } from "@wgw/openapi-types/drive-types";

export type DriveSharedListingOperations = Pick<DriveShareOperations, "listSharedWithMe">;

/** Map `shared-with-me` API entries to Drive files (drops unresolvable rows). */
export function mapDriveSharedWithMeEntries(
  entries: readonly DriveSharedWithMeEntry[],
  username: string,
): DriveFile[] {
  const files: DriveFile[] = [];
  for (const entry of entries) {
    const file = driveFileFromSharedWithMeEntry(entry, username);
    if (file) files.push(file);
  }
  return files;
}

/** Load Shared with me entries and map them to `DriveFile`s. */
export async function fetchDriveSharedWithMeListing(
  operations: DriveSharedListingOperations,
  username: string,
  opts?: { signal?: AbortSignal },
): Promise<DriveFile[]> {
  const entries = await operations.listSharedWithMe({ signal: opts?.signal });
  return mapDriveSharedWithMeEntries(entries, username);
}

/** At most this many shared folders are opened to find the files inside them. */
export const DRIVE_SHARED_WALK_FOLDER_LIMIT = 100;

/**
 * Shared with me and every file inside the shared folders, for a home without a file tree
 * (someone from outside, Epic #2840): a Doc in a shared folder belongs on the Docs home too.
 * Folders open breadth-first, at most {@link DRIVE_SHARED_WALK_FOLDER_LIMIT}; one that cannot
 * be read is left out.
 */
export async function fetchDriveSharedWithMeFiles(
  shareOperations: DriveSharedListingOperations,
  operations: Pick<DriveAPIOperations, "listDirectory">,
  username: string,
  opts?: { signal?: AbortSignal },
): Promise<DriveFile[]> {
  const shared = await fetchDriveSharedWithMeListing(shareOperations, username, opts);
  const found = [...shared];
  const seen = new Set(shared.map((file) => file.apiPath ?? file.id));
  const queue = shared.flatMap((file) =>
    file.kind === "folder" && file.apiPath ? [file.apiPath] : [],
  );
  for (let opened = 0; queue.length > 0 && opened < DRIVE_SHARED_WALK_FOLDER_LIMIT; opened++) {
    const folder = queue.shift()!;
    let entries: DriveUIData["directory"]["files"];
    try {
      entries = (await operations.listDirectory(folder, { signal: opts?.signal })).directory.files;
    } catch (error) {
      if (opts?.signal?.aborted) throw error;
      continue;
    }
    for (const entry of entries) {
      const file = driveFileFromEntry(entry, username);
      const key = file.apiPath ?? file.id;
      if (seen.has(key)) continue;
      seen.add(key);
      found.push(file);
      if (file.kind === "folder" && file.apiPath) queue.push(file.apiPath);
    }
  }
  return found;
}
