import { useEffect, useMemo, useState } from "react";
import type { DriveRights } from "@wgw/openapi-types/drive-types";
import type { DriveShareOperations } from "@/lib/files/drive-types";
import { useConnectivity } from "@/hooks/use-connectivity";
import { normalizeApiVirtualPath } from "@/lib/files/api-path";
import { forgetShareRights, recallShareRights, rememberShareRights } from "./share-rights-memory";
import { useShareAtPath } from "@/share-ui/use-share-at-path";

export type UseDriveShareMyRightsArgs = {
  path: string;
  operations?: DriveShareOperations;
  enabled?: boolean;
  /**
   * The signed-in member. A file in their own home (`/users/{username}/…`) is theirs: the
   * server gives its owner every right there (sharing too, below the drive root), so those
   * rights are known at once and the editor opens editable without asking. Docs and Sheets pass
   * it: comment and review are rights of their collaborative files, which the owner has too.
   */
  username?: string;
};

export type UseDriveShareMyRightsResult = {
  /**
   * The server's answer for this path; offline or after a failed read, the last answer this
   * device kept for it. `null` while none is known or when fetch is disabled.
   */
  myRights: DriveRights | null;
  /** `undefined` while loading (hide Share until known); then boolean. */
  mayShare: boolean | undefined;
  /** `undefined` while loading; then boolean (`true` = full access). */
  mayManageStructure: boolean | undefined;
  /** True while enabled and no rights for this path are known yet (a failed read counts). */
  loading: boolean;
  /** The server answered that the caller has no rights on this path (it stays locked). */
  refused: boolean;
  /** `myRights` came from a server answer for this path (not memory, not the owner rule). */
  answered: boolean;
  /** Goes up with each server answer for this path; null before the first. */
  answerId: number | null;
  /** Ask the server again; resolves when that read is done. */
  refetch: () => Promise<unknown>;
};

const OWNER_RIGHTS: DriveRights = {
  mayView: true,
  mayComment: true,
  mayReview: true,
  mayEditContent: true,
  mayManageStructure: true,
  mayShare: true,
};

/**
 * The rights the server gives `username` on a path in their own home, or null when the path is
 * not one: someone else's file, a Team's, the drive root itself (not shareable), or Notes (which
 * keep their own, narrower rights).
 */
export function ownHomeRights(path: string, username: string | undefined): DriveRights | null {
  const user = username?.trim().toLowerCase();
  if (!user) return null;
  const [, root, owner, first] = normalizeApiVirtualPath(path).split("/");
  if (root !== "users" || owner?.toLowerCase() !== user || !first) return null;
  if (first === ".notes") return null;
  return OWNER_RIGHTS;
}

/**
 * Resolves `myRights` from shares at-path for the active file; the owner's own files
 * resolve at once, without a request.
 */
export function useDriveShareMyRights({
  path,
  operations,
  enabled = true,
  username,
}: UseDriveShareMyRightsArgs): UseDriveShareMyRightsResult {
  const wanted = enabled && Boolean(operations && path.trim());
  const owned = wanted ? ownHomeRights(path, username) : null;
  const canFetch = wanted && owned === null;

  const {
    data,
    loading,
    error,
    refused: readRefused,
    answerId,
    refetch,
  } = useShareAtPath({
    path,
    operations: operations!,
    enabled: canFetch,
  });
  const { online } = useConnectivity();
  const memoryUser = username?.trim() ?? "";

  // The server's answer always wins over memory: rights, or a refusal (no rights here).
  const refused = canFetch && readRefused;

  // Keep each answer, so the file opens with these rights offline or while a read fails; a
  // refusal drops what was kept.
  useEffect(() => {
    if (!canFetch || !memoryUser) return;
    if (data) void rememberShareRights(memoryUser, path, data.myRights);
    else if (refused) void forgetShareRights(memoryUser, path);
  }, [canFetch, data, memoryUser, path, refused]);

  // Memory answers only while the server cannot: offline, or a read that failed to reach it.
  const wantsRecall =
    canFetch && !data && !refused && memoryUser !== "" && (!online || error !== null);
  const [recalled, setRecalled] = useState<{ path: string; rights: DriveRights | null } | null>(
    null,
  );
  useEffect(() => {
    if (!wantsRecall) return;
    let current = true;
    void recallShareRights(memoryUser, path).then((rights) => {
      if (current) setRecalled({ path, rights });
    });
    return () => {
      current = false;
    };
  }, [wantsRecall, memoryUser, path]);
  const remembered = wantsRecall && recalled?.path === path ? recalled.rights : null;

  const myRights = useMemo(() => {
    if (owned) return owned;
    if (!canFetch) return null;
    return data?.myRights ?? remembered;
  }, [canFetch, data, owned, remembered]);

  const mayShare = useMemo(() => {
    if (myRights) return myRights.mayShare;
    if (!canFetch) return undefined;
    if (loading) return undefined;
    return false;
  }, [canFetch, loading, myRights]);

  const mayManageStructure = useMemo(() => {
    if (myRights) return myRights.mayManageStructure;
    if (!canFetch) return undefined;
    if (loading) return undefined;
    return false;
  }, [canFetch, loading, myRights]);

  // Until rights for this path are known, a failed read included, the caller stays locked.
  return {
    myRights,
    mayShare,
    mayManageStructure,
    loading: wanted && myRights === null,
    refused,
    answered: canFetch && Boolean(data),
    answerId: canFetch ? answerId : null,
    refetch,
  };
}
