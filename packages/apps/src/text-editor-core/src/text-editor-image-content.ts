import { fetchFileContentByNodeId } from "@/lib/api/wgw/file-content";

export type DocsImageContentFetcher = (nodeId: string, signal?: AbortSignal) => Promise<Blob>;

/** Authenticated content-by-id read (Chunk A). Session bearer, not cookies. */
export const fetchDocsImageContentByNodeId: DocsImageContentFetcher = fetchFileContentByNodeId;
