import { fetchFileVersionContent } from "@/lib/api/wgw/file-versions";
import { collabUrlKeepsBom } from "@/lib/collab/docs-collab-server-io";

/**
 * The full text of a version, exactly as stored, read from its JMAP blob
 * (#3225). A spreadsheet keeps its byte order mark, as the collab read does
 * (YCSV spec §2.4); other documents drop it, as the editor reads them.
 */
export async function fetchVersionContent(documentUrl: string, versionId: string): Promise<string> {
  return fetchFileVersionContent(versionId, undefined, { keepBom: collabUrlKeepsBom(documentUrl) });
}
