import { collabUrlKeepsBom } from "@/lib/collab/docs-collab-server-io";
import { CollabHttpError } from "@/lib/collab/docs-collab-utils";
import { wgwErrorMessageFromBody } from "@/lib/api/wgw/http";
import { parseRetryAfterMs } from "@/lib/offline/core/background-sync-pacer";

const COLLAB_PATH = "/files/collaboration";

/**
 * `GET files/versions/{versionId}/content` next to a document's collab URL (same base, same
 * auth). Returns null when the URL is not a collab URL.
 */
export function versionContentUrl(documentUrl: string, versionId: string): string | null {
  const at = documentUrl.indexOf(COLLAB_PATH);
  if (at < 0) return null;
  return `${documentUrl.slice(0, at)}/files/versions/${encodeURIComponent(versionId)}/content`;
}

/**
 * The full text of a version, exactly as stored. A spreadsheet keeps its byte order mark,
 * as the collab read does (YCSV spec §2.4).
 */
export async function fetchVersionContent(
  documentUrl: string,
  versionId: string,
  authToken?: string,
): Promise<string> {
  const url = versionContentUrl(documentUrl, versionId);
  if (!url) throw new Error("This document has no version history.");
  const res = await fetch(url, {
    headers: authToken
      ? { Accept: "text/plain", Authorization: `Bearer ${authToken}` }
      : { Accept: "text/plain" },
  });
  if (!res.ok) {
    throw new CollabHttpError(
      wgwErrorMessageFromBody(await res.text(), res.status, res.statusText),
      res.status,
      parseRetryAfterMs(res.headers.get("Retry-After")),
    );
  }
  const bytes = await res.arrayBuffer();
  return new TextDecoder("utf-8", { ignoreBOM: collabUrlKeepsBom(documentUrl) }).decode(bytes);
}
