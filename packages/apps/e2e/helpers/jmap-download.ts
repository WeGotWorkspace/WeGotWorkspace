/**
 * Signed-in Drive reads file bytes through the JMAP blob download (#3222):
 * `/api/v1/jmap/download/{accountId}/{blobId}/{name}?type=…`, not `/files/content?path=`.
 * Specs that hold, refuse or count file-body reads match this URL and tell files
 * apart by the `name` segment.
 */

/** Playwright route glob for every JMAP blob download. */
export const JMAP_DOWNLOAD_GLOB = "**/api/v1/jmap/download/**";

const DOWNLOAD_PATH = /\/api\/v1\/jmap\/download\/[^/]+\/[^/]+\/([^/?]+)/;

/** True for a JMAP blob download request. */
export function isJmapDownload(url: string): boolean {
  return DOWNLOAD_PATH.test(new URL(url).pathname);
}

/** The file name a JMAP download URL carries, or "" for any other URL. */
export function downloadedName(url: string): string {
  const match = DOWNLOAD_PATH.exec(new URL(url).pathname);
  return match ? decodeURIComponent(match[1]!) : "";
}
