import { fetchDriveFileNodeLocation } from "@/lib/api/wgw/drive-node-locate";
import { DOCS_HOME_EXTENSIONS } from "@/lib/files/docs-home-listing";
import { uiPathFromApiPath } from "@/lib/files/drive-path-utils";
import { extensionFromFileName } from "@/lib/files/file-name-utils";
import { isSheetsFilePath } from "@/lib/files/file-home-kind";
import { openTabAt } from "@/lib/files/open-tab-at";

/**
 * Where a file in a chat message opens, by node id: Sheets for spreadsheets, Docs for
 * Markdown and text. Other files have no editor; they open in Drive (see
 * {@link openChatFileInDrive}), so this answers null.
 */
export function chatFileHref(nodeId: string, name: string): string | null {
  if (isSheetsFilePath(name)) return `/sheets?id=${encodeURIComponent(nodeId)}`;
  if ((DOCS_HOME_EXTENSIONS as readonly string[]).includes(extensionFromFileName(name))) {
    return `/docs?id=${encodeURIComponent(nodeId)}`;
  }
  return null;
}

/** The Drive address of the folder a file lives in, by node id (followed through renames and moves). */
export async function driveFolderHrefForNode(nodeId: string, username: string): Promise<string> {
  const location = await fetchDriveFileNodeLocation({ id: nodeId });
  const parent = location.path.replace(/\/[^/]*$/u, "") || "/";
  return `/drive?view=folder&path=${encodeURIComponent(uiPathFromApiPath(parent, username))}`;
}

/**
 * Opens the folder a file lives in, in Drive, in a new tab. The file's current path comes
 * from `GET files/node`, so a rename or move since the message was sent is followed. The tab
 * is opened first, inside the click, so a pop-up blocker lets it through.
 */
export async function openChatFileInDrive(nodeId: string, username: string): Promise<void> {
  return openTabAt(() => driveFolderHrefForNode(nodeId, username));
}
