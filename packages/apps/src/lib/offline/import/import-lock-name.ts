import { offlineAccountKeyFromUsername } from "@/lib/offline/core/offline-db";

/**
 * Cross-tab lock name of the importer for one account. Separate from
 * `wgw-drive-uploader:<account>` so a long Drive upload does not block an
 * import and the reverse. Like the uploader's lock it must also differ from
 * the token refresh lock: the importer holds it while `wgwFetch` runs.
 */
export function importerLockName(username: string): string {
  return `wgw-importer:${offlineAccountKeyFromUsername(username)}`;
}
