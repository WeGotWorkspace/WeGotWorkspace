import type { DriveShareOperations } from "@/lib/files/drive-types";

/**
 * Drive shares over JMAP (#3223), loaded on first use: the share dialogs and Shared with me
 * call these, and the JMAP code behind them (`drive-share-jmap`) stays out of the start-up
 * bundle until one of them runs.
 */

type ShareJmap = typeof import("@/lib/api/wgw/drive-share-jmap");
export type { JmapFileShare } from "@/lib/api/wgw/drive-share-jmap";

let shareJmap: Promise<ShareJmap> | null = null;

function onDemand<K extends keyof ShareJmap>(name: K): ShareJmap[K] {
  return (async (...args: unknown[]) => {
    shareJmap ??= import("@/lib/api/wgw/drive-share-jmap");
    const operation = (await shareJmap)[name] as (...a: unknown[]) => unknown;
    return operation(...args);
  }) as ShareJmap[K];
}

export const fetchDriveSharedWithMe = onDemand("fetchDriveSharedWithMe");

export function createWgwDriveShareOperations(): DriveShareOperations {
  return {
    getAtPath: onDemand("fetchDriveShareAtPath"),
    getByPrincipal: onDemand("fetchDriveShareByPrincipal"),
    searchPrincipals: onDemand("searchDriveSharePrincipals"),
    listSharedWithMe: fetchDriveSharedWithMe,
    createShare: onDemand("createDriveShare"),
    patchShare: onDemand("patchDriveShare"),
    deleteShare: onDemand("deleteDriveShare"),
    createInvite: onDemand("createDriveShareInvite"),
    deleteInvite: onDemand("deleteDriveShareInvite"),
    resendInvite: onDemand("resendDriveShareInvite"),
    revokeAllPublic: onDemand("revokeAllDrivePublicShares"),
  };
}
