import { readOpenedItemIds } from "@/lib/offline/core/opened-items";
import {
  isManualDriveAvailability,
  listDriveAvailability,
} from "@/lib/offline/drive/drive-availability-store";

/**
 * The files whose bodies `lean` keeps outside its window: the ones the user pinned
 * (manual availability) or opened. Ids are Drive API paths without a leading slash.
 */
export async function readBodySyncKeptIds(
  username: string,
  app: "drive" | "docs",
): Promise<Set<string>> {
  const kept = await readOpenedItemIds(username, app);
  for (const row of await listDriveAvailability(username)) {
    if (isManualDriveAvailability(row)) kept.add(row.id);
  }
  return kept;
}
