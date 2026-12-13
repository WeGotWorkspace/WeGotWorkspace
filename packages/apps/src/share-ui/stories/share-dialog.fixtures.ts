import type { DriveShare, DriveShareAtPath } from "@wgw/openapi-types/drive-types";
import type { DriveShareOperations } from "@/lib/files/drive-types";
import { fullDriveMyRights } from "@/lib/api/mock/drive-mock-my-rights";
import { mockDriveShareAtPath } from "@/lib/api/mock/drive-share-fixtures";
import { createMockDriveShareOperations } from "@/lib/api/mock/drive-share-mock";

export const SHARE_STORY_PATH = mockDriveShareAtPath.path;
export const SHARE_STORY_TITLE = "report.md";

function cloneAtPath(overrides: Partial<DriveShareAtPath> = {}): DriveShareAtPath {
  return {
    ...mockDriveShareAtPath,
    ...overrides,
  };
}

export const shareStoryAtPathPublicOn = cloneAtPath();

export const shareStoryAtPathPublicPasswordOn = cloneAtPath({
  publicShares: mockDriveShareAtPath.publicShares.map((entry) => ({
    ...entry,
    hasPassword: true,
  })),
  directShares: mockDriveShareAtPath.directShares.map((entry) =>
    entry.share.kind === "public"
      ? {
          ...entry,
          share: {
            ...entry.share,
            hasPassword: true,
          },
        }
      : entry,
  ),
});

export const shareStoryAtPathPublicOff = cloneAtPath({
  publicShares: [],
  directShares: mockDriveShareAtPath.directShares.filter((entry) => entry.share.kind !== "public"),
});

export const shareStoryAtPathInherited = cloneAtPath();

export const shareStoryAtPathReadOnlyMember = cloneAtPath({
  memberAccess: mockDriveShareAtPath.memberAccess.map((member) =>
    member.username === "alice"
      ? {
          ...member,
          editable: false,
          editHint: "Access is inherited from the Projects folder.",
        }
      : member,
  ),
});

export function createShareStoryOperations(
  atPath: DriveShareAtPath = shareStoryAtPathPublicOn,
): DriveShareOperations {
  let currentAtPath = cloneAtPath(atPath);
  let nextStoryShareId = currentAtPath.directShares.length;
  const base = createMockDriveShareOperations();
  return {
    ...base,
    getAtPath: async (path) => ({
      ...currentAtPath,
      path,
    }),
    createShare: async (body) => {
      const hasPassword =
        body.password !== null && body.password !== undefined && body.password.trim() !== "";
      const created: DriveShare = {
        id: `story-share-${(nextStoryShareId += 1)}`,
        path: body.path,
        kind: body.kind,
        defaultAccess: body.defaultAccess,
        publicToken: body.kind === "public" ? `story-public-token-${nextStoryShareId}` : null,
        hasPassword,
        expiresAt: body.expiresAt ?? null,
        updatedAt: "2026-07-02T10:00:00.000Z",
        shareWith: body.shareWith ?? null,
        myRights: fullDriveMyRights,
      };
      // At-path returns the full share on directShares and a summary on
      // publicShares (DriveShareService). Non-public kinds are unused here.
      if (body.kind === "public") {
        currentAtPath = {
          ...currentAtPath,
          directShares: [
            ...currentAtPath.directShares,
            { share: created, relationship: "direct", status: "active" },
          ],
          publicShares: [
            ...currentAtPath.publicShares,
            {
              shareId: created.id,
              sharePath: body.path,
              defaultAccess: created.defaultAccess,
              hasPassword,
              inherited: false,
              status: "active",
            },
          ],
        };
      }
      return created;
    },
    patchShare: async (shareId, body) => {
      // Patch the story's own state: shares created here are unknown to the base mock.
      const current = currentAtPath.directShares.find((entry) => entry.share.id === shareId)?.share;
      if (!current) {
        throw new Error(`Share not found: ${shareId}`);
      }
      const passwordProvided = Object.prototype.hasOwnProperty.call(body, "password");
      const updated: DriveShare = {
        ...current,
        defaultAccess: body.defaultAccess ?? current.defaultAccess,
        expiresAt: body.expiresAt === undefined ? current.expiresAt : body.expiresAt,
        shareWith: body.shareWith === undefined ? current.shareWith : body.shareWith,
        hasPassword: passwordProvided
          ? body.password !== null && body.password !== undefined && body.password !== ""
          : current.hasPassword,
        updatedAt: body.updatedAt ?? new Date().toISOString(),
      };
      currentAtPath = {
        ...currentAtPath,
        directShares: currentAtPath.directShares.map((entry) =>
          entry.share.id === shareId ? { ...entry, share: updated } : entry,
        ),
        publicShares: currentAtPath.publicShares.map((entry) =>
          entry.shareId === shareId
            ? { ...entry, hasPassword: updated.hasPassword, defaultAccess: updated.defaultAccess }
            : entry,
        ),
      };
      return updated;
    },
    deleteShare: async (shareId) => {
      currentAtPath = {
        ...currentAtPath,
        directShares: currentAtPath.directShares.filter((entry) => entry.share.id !== shareId),
        publicShares: currentAtPath.publicShares.filter((entry) => entry.shareId !== shareId),
      };
    },
  };
}
