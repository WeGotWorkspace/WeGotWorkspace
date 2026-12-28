import { ApiError } from "@/lib/api/api-error";
import { wgwFetch, wgwReadJson } from "@/lib/api/wgw/http";
import { withoutLegacyData } from "@/lib/api/wgw/legacy-data";
import { createTabSharedRead, TAB_READ_KEEP_MS } from "@/lib/api/wgw/tab-shared-read";
import type { WgwDriveUserData, WgwDriveUserResponse } from "@/lib/api/wgw/types";
import { wgwSessionOwner } from "@/lib/api/wgw/wgw-jmap-client";

/** HTTP failure from Drive context or an RFC 8620 blob endpoint. */
export class DriveTransportError extends ApiError {
  constructor(message: string, status: number) {
    super(message, status);
    this.name = "DriveTransportError";
  }
}

/** `GET /files/context`, once per view open however many Drive modules ask. */
const driveUserRead = createTabSharedRead<WgwDriveUserData>({
  load: async () => {
    const res = await wgwFetch("/files/context");
    if (!res.ok) {
      throw new DriveTransportError(`GET /files/context failed (${res.status})`, res.status);
    }
    return withoutLegacyData((await wgwReadJson(res)) as WgwDriveUserResponse);
  },
  identity: wgwSessionOwner,
  keepMs: TAB_READ_KEEP_MS,
  dropOnPush: true,
});

export async function fetchDriveUser(opts?: { signal?: AbortSignal }): Promise<WgwDriveUserData> {
  return structuredClone(await driveUserRead.read(opts));
}
