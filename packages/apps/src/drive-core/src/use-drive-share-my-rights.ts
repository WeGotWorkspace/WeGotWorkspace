import { useMemo } from "react";
import type { DriveRights } from "@wgw/openapi-types/drive-types";
import type { DriveShareOperations } from "@/lib/files/drive-types";
import { normalizeApiVirtualPath } from "@/lib/files/api-path";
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
  /** `null` while loading or when fetch is disabled / failed. */
  myRights: DriveRights | null;
  /** `undefined` while loading (hide Share until known); then boolean. */
  mayShare: boolean | undefined;
  /** `undefined` while loading; then boolean (`true` = full access). */
  mayManageStructure: boolean | undefined;
  loading: boolean;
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

  const { data, loading } = useShareAtPath({
    path,
    operations: operations!,
    enabled: canFetch,
  });

  const myRights = useMemo(() => {
    if (owned) return owned;
    if (!canFetch) return null;
    if (!data) return null;
    return data.myRights;
  }, [canFetch, data, owned]);

  const mayShare = useMemo(() => {
    if (owned) return owned.mayShare;
    if (!canFetch) return undefined;
    if (!data && loading) return undefined;
    if (!data) return false;
    return data.myRights.mayShare;
  }, [canFetch, data, loading, owned]);

  const mayManageStructure = useMemo(() => {
    if (owned) return owned.mayManageStructure;
    if (!canFetch) return undefined;
    if (!data && loading) return undefined;
    if (!data) return false;
    return data.myRights.mayManageStructure;
  }, [canFetch, data, loading, owned]);

  return { myRights, mayShare, mayManageStructure, loading: canFetch && loading };
}
