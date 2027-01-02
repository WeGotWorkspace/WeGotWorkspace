import { UnexpectedApiResponseError } from "@/lib/api/api-error";
import {
  call,
  remember,
  setFailure,
  USING,
  versionCall,
  type SetResult,
} from "@/lib/api/wgw/file-versions";
import { JmapMethodError } from "@/lib/jmap-client";
import type {
  FileVersion,
  FileVersionRecord,
  FileVersionRestoreResult,
} from "@/lib/versions/types";

/**
 * The version calls only the history panel makes (#3225): rename and the server
 * restore. Apart from `file-versions.ts`, so they load with the panel and stay
 * out of the Docs and Tasks route chunks.
 */

/** `FileVersion/set` update: renames a version, or clears its name with null. */
export async function renameFileVersion(
  versionId: string,
  name: string | null,
): Promise<FileVersion> {
  return versionCall("FileVersion/set", async (session) => {
    const response = await session.client.request(
      [
        [
          "FileVersion/set",
          { accountId: session.accountId, update: { [versionId]: { name } } },
          "s",
        ],
        ["FileVersion/get", { accountId: session.accountId, ids: [versionId] }, "g"],
      ],
      USING,
    );
    const [setName, setArgs] = response.methodResponses[0] ?? [];
    if (setName === "error")
      throw new JmapMethodError("FileVersion/set", "s", setArgs as { type: string });
    const result = setArgs as SetResult;
    if (!result.updated || !(versionId in result.updated)) {
      throw setFailure("FileVersion/set", result.notUpdated?.[versionId]);
    }
    const [, getArgs] = response.methodResponses[1] ?? [];
    const record = (getArgs as { list?: FileVersionRecord[] } | undefined)?.list?.[0];
    if (!record?.versionId)
      throw new UnexpectedApiResponseError("FileVersion/set returned no version");
    return remember([record])[0]!;
  });
}

/** `FileVersion/restore`: the server restore, used when no editor is open. */
export async function restoreFileVersionOnServer(
  versionId: string,
): Promise<FileVersionRestoreResult> {
  return versionCall("FileVersion/restore", async (session) => {
    const result = await call<Partial<FileVersionRestoreResult>>(session, "FileVersion/restore", {
      id: versionId,
    });
    if (!result.restored) {
      throw new UnexpectedApiResponseError("FileVersion/restore returned no version");
    }
    return {
      restored: remember([result.restored])[0]!,
      beforeRestoreVersionId: result.beforeRestoreVersionId ?? null,
    };
  });
}
