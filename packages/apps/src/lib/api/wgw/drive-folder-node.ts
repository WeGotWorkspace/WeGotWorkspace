import { driveJmapSession, resolveFileNodeId } from "@/lib/api/wgw/drive-jmap";

/**
 * The FileNode id of the Drive folder at an API path, a drive's top folder included
 * (`/users/<name>`, `/groups/<slug>/Invoices`). For an app that picks a folder by path and
 * hands its id to the server (Mail's "Save to Drive…", #401).
 */
export async function fetchDriveFolderNodeId(
  apiPath: string,
  username: string,
  opts?: { signal?: AbortSignal },
): Promise<string> {
  return resolveFileNodeId(await driveJmapSession(), apiPath, username, opts?.signal);
}
