import {
  createNamedFileVersion,
  fetchFileVersionContent,
  fetchFileVersions,
} from "@/lib/api/wgw/file-versions";
import { renameFileVersion, restoreFileVersionOnServer } from "@/lib/api/wgw/file-versions-panel";
import type { FileVersion, FileVersionList, FileVersionRestoreResult } from "@/lib/versions/types";

/**
 * Where the history data hook reads versions from. The live source calls the
 * JMAP `FileVersion` methods (#3225); the mock source serves the chunk 0 fixtures for Storybook and
 * tests (Epic #2399).
 */
export type FileVersionsSource = {
  list: (
    nodeId: string,
    before: string | null,
    signal?: AbortSignal,
    /** Page size; the first page only, to reload the range already shown. */
    limit?: number,
  ) => Promise<FileVersionList>;
  content: (versionId: string, signal?: AbortSignal) => Promise<string>;
  /** Seals the head under a name. */
  name: (nodeId: string, name: string) => Promise<FileVersion>;
  /** Renames a version; null clears the name. */
  rename: (versionId: string, name: string | null) => Promise<FileVersion>;
  /** The server restore, when no editor is open. */
  restore: (versionId: string) => Promise<FileVersionRestoreResult>;
};

export const liveFileVersionsSource: FileVersionsSource = {
  list: (nodeId, before, signal, limit) =>
    fetchFileVersions(nodeId, { before, signal, ...(limit ? { limit } : {}) }),
  content: (versionId, signal) => fetchFileVersionContent(versionId, signal),
  name: createNamedFileVersion,
  rename: renameFileVersion,
  restore: restoreFileVersionOnServer,
};
