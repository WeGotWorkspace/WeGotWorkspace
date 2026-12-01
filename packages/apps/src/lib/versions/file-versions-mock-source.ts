import {
  mockCorruptFileVersionId,
  mockFileVersionContents,
  mockFileVersions,
} from "@/lib/api/mock/file-versions-fixtures";
import { FileVersionsRequestError } from "@/lib/api/wgw/file-versions";
import type { FileVersionsSource } from "@/lib/versions/file-versions-source";

/** The chunk 0 fixtures as one page; a corrupt version answers 409 `version_corrupt`. */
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
};
