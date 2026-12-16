import { EXTERNAL_HOME_PATH } from "@/lib/api/wgw/external-account";
import { fileAppIconFor, fileAppRouteForPath } from "@/lib/files/file-home-kind";

/**
 * Where a guest lands after signing in for a shared item: a Doc or Sheet opens in its
 * editor; anything else (a folder, a PDF) opens Drive, which lists what was shared with them.
 */
export function guestLandingHref(sharePath: string): string {
  const path = sharePath.trim();
  const name = path.replace(/\/+$/, "").split("/").pop() ?? "";
  if (path && fileAppIconFor(name) !== null) {
    const query = new URLSearchParams({ file: path.replace(/^\/+/, "") });
    return `${fileAppRouteForPath(path)}?${query.toString()}`;
  }
  return EXTERNAL_HOME_PATH;
}
