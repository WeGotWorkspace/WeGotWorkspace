import { fetchDriveFileNodeLocation } from "@/lib/api/wgw/drive-node-locate";
import { DOCS_HOME_EXTENSIONS } from "@/lib/files/docs-home-listing";
import { uiPathFromApiPath } from "@/lib/files/drive-path-utils";
import { extensionFromFileName } from "@/lib/files/file-name-utils";
import { isSheetsFilePath } from "@/lib/files/file-home-kind";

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

/**
 * Opens the folder a file lives in, in Drive, in a new tab. The file's current path comes
 * from `GET files/node`, so a rename or move since the message was sent is followed. The tab
 * is opened first, inside the click, so a pop-up blocker lets it through.
 */
export async function openChatFileInDrive(nodeId: string, username: string): Promise<void> {
  const tab = window.open("", "_blank");
  if (tab) tab.opener = null;
  try {
    const location = await fetchDriveFileNodeLocation({ id: nodeId });
    const parent = location.path.replace(/\/[^/]*$/u, "") || "/";
    const folder = encodeURIComponent(uiPathFromApiPath(parent, username));
    const href = `/drive?view=folder&path=${folder}`;
    if (tab) tab.location.href = href;
    else window.location.assign(href);
  } catch (error) {
    tab?.close();
    throw error;
  }
}
