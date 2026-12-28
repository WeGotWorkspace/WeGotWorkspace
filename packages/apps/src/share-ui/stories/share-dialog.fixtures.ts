import type {
  DriveShare,
  DriveShareAccess,
  DriveShareAtPath,
  DriveShareEffectiveGrant,
  DriveShareInvite,
} from "@wgw/openapi-types/drive-types";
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

const STORY_GUEST_USERNAME = "gst-sam-rivera";

/** One accepted guest from outside and one pending invitation (#2840). */
export const shareStoryAtPathWithGuests = cloneAtPath({
  effectiveGrants: [
    ...mockDriveShareAtPath.effectiveGrants,
    {
      principal: STORY_GUEST_USERNAME,
      principalType: "user",
      access: "edit",
      status: "active",
      invitedEmail: "sam@studio-noord.nl",
      source: mockDriveShareAtPath.effectiveGrants[0]!.source,
      removal: {
        method: "patch_share_with",
        shareId: mockDriveShareAtPath.directShares[0]!.share.id,
        principal: STORY_GUEST_USERNAME,
      },
    },
  ],
  memberAccess: [
    ...mockDriveShareAtPath.memberAccess,
    {
      username: STORY_GUEST_USERNAME,
      displayName: "Sam Rivera",
      access: "edit",
      viaGroup: null,
      editable: true,
      source: mockDriveShareAtPath.effectiveGrants[0]!.source,
      removal: {
        method: "patch_share_with",
        shareId: mockDriveShareAtPath.directShares[0]!.share.id,
        principal: STORY_GUEST_USERNAME,
      },
    },
  ],
});

/** No one from outside yet. */
export const shareStoryAtPathNoGuests = cloneAtPath({
  effectiveGrants: mockDriveShareAtPath.effectiveGrants.filter(
    (grant) => grant.principalType !== "email",
  ),
});

type ShareStoryOptions = {
  /** This workspace cannot send mail: invitations come back with a link to pass on. */
  mailDisabled?: boolean;
};

const INVITE_TTL_MS = 14 * 24 * 60 * 60 * 1000;

export function createShareStoryOperations(
  atPath: DriveShareAtPath = shareStoryAtPathPublicOn,
  { mailDisabled = false }: ShareStoryOptions = {},
): DriveShareOperations {
  let currentAtPath = cloneAtPath(atPath);
  let nextStoryShareId = currentAtPath.directShares.length;
  const storyInvite = (id: string, email: string, access: DriveShareAccess): DriveShareInvite => ({
    id,
    email,
    access,
    expiresAt: new Date(Date.now() + INVITE_TTL_MS).toISOString(),
    mailed: !mailDisabled,
    inviteLink: mailDisabled ? `http://localhost:6016/invite/${id}` : null,
    existingAccount: false,
  });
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
      // A per-person change (`shareWith: { name: { access } | null }`) updates the rows.
      for (const [principal, grant] of Object.entries(body.shareWith ?? {})) {
        const access = grant?.access;
        currentAtPath = {
          ...currentAtPath,
          effectiveGrants: access
            ? currentAtPath.effectiveGrants.map((entry) =>
                entry.principal === principal ? { ...entry, access } : entry,
              )
            : currentAtPath.effectiveGrants.filter((entry) => entry.principal !== principal),
          memberAccess: access
            ? currentAtPath.memberAccess.map((entry) =>
                entry.username === principal ? { ...entry, access } : entry,
              )
            : currentAtPath.memberAccess.filter((entry) => entry.username !== principal),
        };
      }
      return updated;
    },
    createInvite: async (shareId, body) => {
      const id = `story-invite-${(nextStoryShareId += 1)}`;
      const grant: DriveShareEffectiveGrant = {
        principal: body.email,
        principalType: "email",
        access: body.access,
        status: "pending",
        inviteId: id,
        source: { shareId, sharePath: currentAtPath.path, inherited: false, status: "active" },
        removal: { method: "delete_invite", shareId },
      };
      currentAtPath = {
        ...currentAtPath,
        effectiveGrants: [...currentAtPath.effectiveGrants, grant],
      };
      return storyInvite(id, body.email, body.access);
    },
    resendInvite: async (_shareId, inviteId) => {
      const grant = currentAtPath.effectiveGrants.find((entry) => entry.inviteId === inviteId);
      if (!grant) throw new Error(`Invitation not found: ${inviteId}`);
      return storyInvite(inviteId, grant.principal, grant.access);
    },
    deleteInvite: async (_shareId, inviteId) => {
      currentAtPath = {
        ...currentAtPath,
        effectiveGrants: currentAtPath.effectiveGrants.filter(
          (entry) => entry.inviteId !== inviteId,
        ),
      };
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
