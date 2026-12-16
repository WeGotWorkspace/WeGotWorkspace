import { isExternalAccount } from "@/lib/api/wgw/external-account";
import { normalizeApiVirtualPath } from "@/lib/files/api-path";

/**
 * The Project folders someone from outside works in (#2841 chunk G), by node id. The server opens
 * them like share roots, but they are not in Shared with me: the Project knows where its folder is.
 */
export async function collaboratorProjectFolders(): Promise<Map<string, string>> {
  const folders = new Map<string, string>();
  if (!isExternalAccount()) return folders;
  const { projectsStore } = await import("@/lib/projects/projects-store");
  for (const project of projectsStore().getSnapshot().projects) {
    const { driveFolderId, driveFolderPath } = project.resources;
    if (driveFolderId && driveFolderPath)
      folders.set(driveFolderId, normalizeApiVirtualPath(driveFolderPath));
  }
  return folders;
}
