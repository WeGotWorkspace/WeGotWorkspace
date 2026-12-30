import { wgwFetch } from "@/lib/api/wgw/http";

/**
 * Authenticated content-by-id read (`GET /files/content?id=`): the server
 * checks the reader's access to that FileNode (Docs images, chat images).
 * Session bearer, not cookies.
 *
 * Still REST (#3222): these attachments are readable through the document or
 * channel they belong to, an access FileNode/get does not model yet, so the
 * JMAP blob download cannot serve a share recipient or a channel member.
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
