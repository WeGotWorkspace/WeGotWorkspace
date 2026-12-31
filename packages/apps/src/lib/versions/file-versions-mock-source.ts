import {
  mockCorruptFileVersionId,
  mockFileVersionContents,
  mockFileVersions,
} from "@/lib/api/mock/file-versions-fixtures";
import { FileVersionsRequestError } from "@/lib/api/wgw/file-versions";
import type { FileVersionsSource } from "@/lib/versions/file-versions-source";

/**
 * The chunk 0 fixtures as one page; a corrupt version answers 409 `version_corrupt`.
 * Name, rename and restore answer as the server would, without changing the list.
 */
export const mockFileVersionsSource: FileVersionsSource = {
  list: async () => ({ versions: mockFileVersions, nextBefore: null }),
  content: async (versionId) => {
    if (versionId === mockCorruptFileVersionId) {
      throw new FileVersionsRequestError("Version is corrupt", 409, "version_corrupt");
    }
    const text = mockFileVersionContents[versionId];
    if (text === undefined) throw new FileVersionsRequestError("Not found", 404, "not_found");
    return text;
  },
  name: async (_nodeId, name) => {
    const head = mockFileVersions[0];
    if (!head) throw new FileVersionsRequestError("Not found", 404, "not_found");
    return { ...head, name, sealedAt: new Date().toISOString() };
  },
  rename: async (versionId, name) => {
    const version = mockFileVersions.find((v) => v.versionId === versionId);
    if (!version) throw new FileVersionsRequestError("Not found", 404, "not_found");
    return { ...version, name };
  },
  restore: async (versionId) => {
    const version = mockFileVersions.find((v) => v.versionId === versionId);
    if (!version) throw new FileVersionsRequestError("Not found", 404, "not_found");
    return {
      restored: { ...version, label: "restored_from", restoredFrom: versionId, sealedAt: null },
      beforeRestoreVersionId: mockFileVersions[0]?.versionId ?? null,
    };
  },
};
