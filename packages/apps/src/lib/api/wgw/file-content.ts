import { wgwFetch } from "@/lib/api/wgw/http";

/**
 * Authenticated content-by-id read (`GET /files/content?id=`): the server
 * checks the reader's access to that FileNode (Docs images, chat images).
 * Session bearer, not cookies.
 */
export async function fetchFileContentByNodeId(
  nodeId: string,
  signal?: AbortSignal,
): Promise<Blob> {
  const res = await wgwFetch(`/files/content?id=${encodeURIComponent(nodeId)}`, { signal });
  if (!res.ok) {
    throw new Error(`GET /files/content failed (${res.status})`);
  }
  return res.blob();
}
