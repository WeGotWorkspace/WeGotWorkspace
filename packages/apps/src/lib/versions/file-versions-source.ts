import { fetchFileVersionContent, fetchFileVersions } from "@/lib/api/wgw/file-versions";
import type { FileVersionList } from "@/lib/versions/types";

/**
 * Where the history data hook reads versions from. The live source calls the
 * REST routes; the mock source serves the chunk 0 fixtures for Storybook and
 * tests (Epic #2399).
 */
export type FileVersionsSource = {
  list: (nodeId: string, before: string | null, signal?: AbortSignal) => Promise<FileVersionList>;
  content: (versionId: string, signal?: AbortSignal) => Promise<string>;
};

export const liveFileVersionsSource: FileVersionsSource = {
  list: (nodeId, before, signal) => fetchFileVersions(nodeId, { before, signal }),
  content: (versionId, signal) => fetchFileVersionContent(versionId, signal),
};
