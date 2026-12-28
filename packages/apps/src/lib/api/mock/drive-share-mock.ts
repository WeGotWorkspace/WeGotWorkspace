import type {
  DriveShare,
  DriveShareAtPath,
  DriveShareCreateRequest,
  DriveShareInvite,
  DriveShareInviteCreateRequest,
  DriveSharePrincipalEntry,
  DriveShareRevokeAllPublicResult,
  DriveShareUpdateRequest,
  DriveSharedWithMeEntry,
} from "@wgw/openapi-types/drive-types";
import type { DriveShareOperations } from "@/lib/files/drive-types";
import { fullDriveMyRights } from "@/lib/api/mock/drive-mock-my-rights";
import {
  mockDriveShareAtPath,
  mockDriveShareByPrincipal,
  mockDriveSharePrincipals,
} from "@/lib/api/mock/drive-share-fixtures";

const SHARED_FIXTURE_PATH = mockDriveShareAtPath.path;

const mockSharedWithMe: DriveSharedWithMeEntry[] = [
  {
    share: {
      id: "c3333333-3333-4333-8333-333333333333",
      path: "/users/hana/Shared Notes.md",
      kind: "member",
      defaultAccess: "edit",
      publicToken: null,
      hasPassword: false,
      expiresAt: null,
      updatedAt: "2026-07-01T10:00:00.000Z",
      shareWith: null,
      myRights: fullDriveMyRights,
    },
    entry: {
      type: "file",
      path: "/users/hana/Shared Notes.md",
      name: "Shared Notes.md",
      size: 2048,
      time: 1_720_000_000,
      modifiedAt: "2024-07-03T09:46:40Z",
      permissions: 0,
      myRights: fullDriveMyRights,
    },
  },
  {
    share: {
      id: "d4444444-4444-4444-8444-444444444444",
      path: "/users/hana/Bindery-Walkthrough.mov",
      kind: "member",
      defaultAccess: "view",
      publicToken: null,
      hasPassword: false,
      expiresAt: null,
      updatedAt: "2026-07-01T10:00:00.000Z",
      shareWith: null,
      myRights: fullDriveMyRights,
    },
    entry: {
      type: "file",
      path: "/users/hana/Bindery-Walkthrough.mov",
      name: "Bindery-Walkthrough.mov",
      size: 1024,
      time: 1_720_000_000,
      modifiedAt: "2024-07-03T09:46:40Z",
      permissions: 0,
      myRights: fullDriveMyRights,
    },
  },
  {
    share: {
      id: "e5555555-5555-4555-8555-555555555555",
      path: "/users/hana/Client Deck",
      kind: "member",
      defaultAccess: "edit",
      publicToken: null,
      hasPassword: false,
      expiresAt: null,
      updatedAt: "2026-07-01T10:00:00.000Z",
      shareWith: null,
      myRights: fullDriveMyRights,
    },
    entry: {
      type: "dir",
      path: "/users/hana/Client Deck",
      name: "Client Deck",
      size: 0,
      time: 1_720_000_000,
      modifiedAt: "2024-07-03T09:46:40Z",
      permissions: 0,
      myRights: fullDriveMyRights,
    },
  },
];

function cloneAtPath(path: string): DriveShareAtPath {
  if (path !== SHARED_FIXTURE_PATH) {
    return {
      ...mockDriveShareAtPath,
      path,
      directShares: [],
      coveringShares: [],
      nestedShares: [],
      grantSources: [],
      effectiveGrants: [],
      memberAccess: [],
      publicShares: [],
    };
  }
  return {
    ...mockDriveShareAtPath,
    path,
    directShares: mockDriveShareAtPath.directShares.map((entry) => ({
      ...entry,
      share: { ...entry.share },
    })),
    publicShares: mockDriveShareAtPath.publicShares.map((entry) => ({ ...entry })),
  };
}

/** Public links are view, or edit on a folder (#1715); the server checks the folder. */
function isPublicLinkAccess(access: string): boolean {
  return access === "view" || access === "edit";
}

function syncPublicSummary(share: DriveShare): void {
  const entry = mockDriveShareAtPath.publicShares.find((item) => item.shareId === share.id);
  if (!entry) return;
  entry.hasPassword = share.hasPassword;
  entry.defaultAccess = share.defaultAccess;
}

function filterPrincipals(query: string): DriveSharePrincipalEntry[] {
  const normalized = query.trim().toLowerCase();
  if (!normalized) return [...mockDriveSharePrincipals];
  return mockDriveSharePrincipals.filter((entry) => {
    const haystack = `${entry.principal} ${entry.displayName}`.toLowerCase();
    return haystack.includes(normalized);
  });
}

export function createMockDriveShareOperations(): DriveShareOperations {
  let nextShareId = 1;
  let nextInviteId = 1;

  return {
    async getAtPath(path) {
      return cloneAtPath(path);
    },
    async getByPrincipal(principal, scope) {
      void scope;
      return {
        ...mockDriveShareByPrincipal,
        principal,
      };
    },
    async searchPrincipals(query) {
      return filterPrincipals(query);
    },
    async listSharedWithMe() {
      return mockSharedWithMe.map((entry) => ({
        share: { ...entry.share },
        ...(entry.entry ? { entry: { ...entry.entry } } : {}),
        ...(entry.viaGroup ? { viaGroup: entry.viaGroup } : {}),
      }));
    },
    async createShare(body: DriveShareCreateRequest) {
      if (body.kind === "public" && !isPublicLinkAccess(body.defaultAccess)) {
        throw new Error("Public links support view access, or edit access on a folder.");
      }
      const hasPassword =
        body.password !== null && body.password !== undefined && body.password.trim() !== "";
      const created: DriveShare = {
        id: `mock-share-${nextShareId++}`,
        path: body.path,
        kind: body.kind,
        defaultAccess: body.defaultAccess,
        publicToken: body.kind === "public" ? `mock-token-${Date.now()}` : null,
        hasPassword,
        expiresAt: body.expiresAt ?? null,
        updatedAt: new Date().toISOString(),
        shareWith: body.shareWith ?? null,
        myRights: fullDriveMyRights,
      };

      if (body.path === SHARED_FIXTURE_PATH) {
        mockDriveShareAtPath.directShares.push({
          share: created,
          relationship: "direct",
          status: "active",
        });
        if (created.kind === "public") {
          mockDriveShareAtPath.publicShares.push({
            shareId: created.id,
            sharePath: created.path,
            defaultAccess: created.defaultAccess,
            hasPassword: created.hasPassword,
            inherited: false,
            status: "active",
          });
        }
      }

      return created;
    },
    async patchShare(shareId, body: DriveShareUpdateRequest) {
      const wrapper = mockDriveShareAtPath.directShares.find((entry) => entry.share.id === shareId);
      const direct = wrapper?.share;
      if (!direct || direct.id !== shareId) {
        throw new Error(`Share not found: ${shareId}`);
      }
      const passwordProvided = Object.prototype.hasOwnProperty.call(body, "password");
      const nextAccess = body.defaultAccess ?? direct.defaultAccess;
      if (direct.kind === "public" && !isPublicLinkAccess(nextAccess)) {
        throw new Error("Public links support view access, or edit access on a folder.");
      }
      const hasPassword = passwordProvided
        ? body.password !== null && body.password !== ""
        : direct.hasPassword;

      Object.assign(direct, {
        defaultAccess: nextAccess,
        expiresAt: body.expiresAt === undefined ? direct.expiresAt : body.expiresAt,
        shareWith: body.shareWith === undefined ? direct.shareWith : body.shareWith,
        hasPassword,
        updatedAt: body.updatedAt ?? new Date().toISOString(),
      });
      syncPublicSummary(direct);

      return { ...direct };
    },
    async deleteShare(shareId) {
      const index = mockDriveShareAtPath.directShares.findIndex(
        (entry) => entry.share.id === shareId,
      );
      if (index >= 0) {
        mockDriveShareAtPath.directShares.splice(index, 1);
      }
      mockDriveShareAtPath.publicShares = mockDriveShareAtPath.publicShares.filter(
        (entry) => entry.shareId !== shareId,
      );
    },
    async createInvite(shareId, body: DriveShareInviteCreateRequest) {
      const invite: DriveShareInvite = {
        id: `mock-invite-${nextInviteId++}`,
        email: body.email,
        access: body.access,
        expiresAt: new Date(Date.now() + 14 * 24 * 60 * 60 * 1000).toISOString(),
        mailed: true,
        inviteLink: null,
        existingAccount: false,
      };
      void shareId;
      return invite;
    },
    async deleteInvite() {
      return;
    },
    async resendInvite(shareId, inviteId) {
      void shareId;
      return {
        id: inviteId,
        email: "guest@example.com",
        access: "view",
        expiresAt: new Date(Date.now() + 14 * 24 * 60 * 60 * 1000).toISOString(),
        mailed: true,
        inviteLink: null,
        existingAccount: false,
      };
    },
    async revokeAllPublic() {
      const result: DriveShareRevokeAllPublicResult = {
        revokedCount: mockDriveShareAtPath.publicShares.length,
        shareIds: mockDriveShareAtPath.publicShares.map((entry) => entry.shareId),
      };
      return result;
    },
  };
}
