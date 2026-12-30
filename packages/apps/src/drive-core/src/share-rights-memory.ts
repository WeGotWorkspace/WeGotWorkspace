import type { DriveRights } from "@wgw/openapi-types/drive-types";
import { normalizeApiVirtualPath } from "@/lib/files/api-path";
import { readMeta, writeMeta } from "@/lib/offline/core/meta-store";
import { readDriveEntryFromCache } from "@/lib/offline/drive/drive-directory-offline-store";

/**
 * The last rights answer per path, kept in the account's Drive offline store (the `meta`
 * table, so the device's storage choice and sign-out wipe apply to it), for opening a file
 * offline or while the rights read fails.
 */

const RIGHT_KEYS = [
  "mayView",
  "mayComment",
  "mayReview",
  "mayEditContent",
  "mayManageStructure",
  "mayShare",
] as const;

/** Kept after the server refused the path: neither memory nor the Drive tree may answer. */
const NO_RIGHTS = "none";

function metaKey(path: string): string {
  return `share-rights:${normalizeApiVirtualPath(path)}`;
}

function asRights(value: unknown): DriveRights | null {
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  return RIGHT_KEYS.every((key) => typeof record[key] === "boolean")
    ? (Object.fromEntries(RIGHT_KEYS.map((key) => [key, record[key]])) as DriveRights)
    : null;
}

export async function rememberShareRights(
  username: string,
  path: string,
  rights: DriveRights,
): Promise<void> {
  try {
    await writeMeta(username, metaKey(path), JSON.stringify(rights), "drive");
  } catch {
    // Nothing to keep on a device that stores nothing: the file then stays locked offline.
  }
}

/** The server refused `path`: drop what was kept, and keep the Drive tree from answering. */
export async function forgetShareRights(username: string, path: string): Promise<void> {
  try {
    await writeMeta(username, metaKey(path), NO_RIGHTS, "drive");
  } catch {
    // Nothing was kept on a device that stores nothing.
  }
}

/**
 * The remembered answer for `path`, else the rights the Drive tree last synced for it,
 * else null. Null after {@link forgetShareRights}, until a new answer is kept.
 */
export async function recallShareRights(
  username: string,
  path: string,
): Promise<DriveRights | null> {
  try {
    const raw = await readMeta(username, metaKey(path), "drive");
    if (raw === NO_RIGHTS) return null;
    const remembered = raw ? asRights(JSON.parse(raw)) : null;
    if (remembered) return remembered;
  } catch {
    // Fall through to the Drive tree.
  }
  try {
    const entry = await readDriveEntryFromCache(username, path);
    return asRights(entry?.myRights);
  } catch {
    return null;
  }
}
