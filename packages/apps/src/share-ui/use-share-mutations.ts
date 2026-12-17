import { useCallback, useState } from "react";
import { useTrackAutosave } from "@/ui/autosave-status";
import type {
  DriveShareAccess,
  DriveShareAtPath,
  DriveShareInvite,
  DriveSharePrincipalEntry,
} from "@wgw/openapi-types/drive-types";
import { useAppToast } from "@/hooks/use-app-toast";
import type { DriveShareOperations } from "@/lib/files/drive-types";
import { uiPermissionToAccess, type ShareUIPermission } from "@/lib/sharing/share-access-map";
import { generateFriendlySharePassword } from "@/share-ui/generate-friendly-share-password";
import { shareLabels } from "@/share-ui/share-labels";
import {
  findDirectMemberShare,
  findDirectPublicShare,
  findShareRecord,
} from "@/share-ui/share-path-utils";

type UseShareMutationsArgs = {
  path: string;
  operations: DriveShareOperations;
  atPath: DriveShareAtPath | null;
  refetch: () => Promise<DriveShareAtPath | null | undefined>;
};

/** The toast text for a failed share change; a conflict also reloads the shares. */
function shareMutationFailure(cause: unknown): { description: string; reload: boolean } {
  const detail = cause instanceof Error ? cause.message : shareLabels.mutationError;
  if (detail.includes("Guest already has access")) {
    return { description: shareLabels.guestAlreadyHasAccess, reload: false };
  }
  if (detail.includes("share_conflict")) {
    return { description: "Someone else changed sharing. Reloading.", reload: true };
  }
  return { description: detail, reload: false };
}

type RunMutation = (key: string, action: () => Promise<void>) => Promise<boolean>;

/** The invitation changes for guests from outside, run through the shared `runMutation`. */
function useGuestInviteMutations({
  path,
  operations,
  atPath,
  refetch,
  runMutation,
}: UseShareMutationsArgs & { runMutation: RunMutation }) {
  const removeGuestInvite = useCallback(
    async (shareId: string, inviteId: string): Promise<boolean> => {
      return runMutation(`invite-remove-${inviteId}`, async () => {
        await operations.deleteInvite(shareId, inviteId);
      });
    },
    [operations, runMutation],
  );

  /**
   * Invite someone from outside by email (#2840). Returns the invitation, so the
   * dialog can show its accept link when this instance could not send the mail.
   */
  const inviteGuest = useCallback(
    async (email: string, permission: ShareUIPermission): Promise<DriveShareInvite | null> => {
      if (!atPath) return null;
      let invite: DriveShareInvite | null = null;
      await runMutation(`invite-create-${email}`, async () => {
        let memberShare = findDirectMemberShare(atPath);
        const created = !memberShare;
        if (!memberShare) {
          memberShare = await operations.createShare({
            path,
            kind: "member",
            defaultAccess: "view",
          });
        }
        try {
          invite = await operations.createInvite(memberShare.id, {
            email,
            access: uiPermissionToAccess(permission),
          });
        } catch (cause) {
          // The member share exists now; reload so a retry reuses it.
          if (created) await refetch().catch(() => undefined);
          throw cause;
        }
      });
      return invite;
    },
    [atPath, operations, path, refetch, runMutation],
  );

  /** Send a pending invitation again; the previous link stops working. */
  const resendGuestInvite = useCallback(
    async (shareId: string, inviteId: string): Promise<DriveShareInvite | null> => {
      let invite: DriveShareInvite | null = null;
      await runMutation(`invite-resend-${inviteId}`, async () => {
        invite = await operations.resendInvite(shareId, inviteId);
      });
      return invite;
    },
    [operations, runMutation],
  );

  return { removeGuestInvite, inviteGuest, resendGuestInvite };
}

/** Grant a team member access, creating the member share when the path has none yet. */
function useTeamGrantMutation({
  path,
  operations,
  atPath,
  refetch,
  runMutation,
}: UseShareMutationsArgs & { runMutation: RunMutation }) {
  const addTeamGrant = useCallback(
    async (entry: DriveSharePrincipalEntry, permission: ShareUIPermission) => {
      if (!atPath) return;
      let memberShare = findDirectMemberShare(atPath);
      if (!memberShare) {
        memberShare = await operations.createShare({
          path,
          kind: "member",
          defaultAccess: "view",
          shareWith: {
            [entry.principal]: { access: uiPermissionToAccess(permission) },
          },
        });
        await refetch();
        return;
      }
      if (!memberShare.updatedAt) return;
      await runMutation(`add-grant-${entry.principal}`, async () => {
        await operations.patchShare(memberShare!.id, {
          updatedAt: memberShare!.updatedAt!,
          shareWith: {
            [entry.principal]: { access: uiPermissionToAccess(permission) },
          },
        });
      });
    },
    [atPath, operations, path, refetch, runMutation],
  );

  return addTeamGrant;
}

export function useShareMutations({ path, operations, atPath, refetch }: UseShareMutationsArgs) {
  const { showError, showSuccess } = useAppToast();
  const [busyKey, setBusyKey] = useState<string | null>(null);
  // The dialog header's Saving / Saved tag follows every change made here.
  const trackAutosave = useTrackAutosave();

  const runMutation = useCallback(
    /** True when the change was stored (errors show their own toast). */
    async (key: string, action: () => Promise<void>): Promise<boolean> => {
      setBusyKey(key);
      try {
        await trackAutosave(async () => {
          await action();
          await refetch();
        });
        return true;
      } catch (cause) {
        const { description, reload } = shareMutationFailure(cause);
        showError(shareLabels.mutationError, { description });
        if (reload) await refetch();
        return false;
      } finally {
        setBusyKey((current) => (current === key ? null : current));
      }
    },
    [refetch, showError, trackAutosave],
  );

  const setPublicEnabled = useCallback(
    async (enabled: boolean): Promise<string | undefined> => {
      if (!atPath) return undefined;
      let generatedPassword: string | undefined;
      await runMutation("public-toggle", async () => {
        const directPublic = findDirectPublicShare(atPath);
        if (enabled) {
          if (directPublic) return;
          generatedPassword = generateFriendlySharePassword();
          await operations.createShare({
            path,
            kind: "public",
            defaultAccess: "view",
            password: generatedPassword,
          });
          return;
        }
        if (!directPublic) return;
        await operations.deleteShare(directPublic.shareId);
      });
      return generatedPassword;
    },
    [atPath, operations, path, runMutation],
  );

  const updatePublicAccess = useCallback(
    async (permission: ShareUIPermission) => {
      if (!atPath) return;
      const directPublic = findDirectPublicShare(atPath);
      if (!directPublic) return;
      const share = findShareRecord(atPath, directPublic.shareId);
      if (!share?.updatedAt) return;
      await runMutation(`public-access-${directPublic.shareId}`, async () => {
        await operations.patchShare(directPublic.shareId, {
          updatedAt: share.updatedAt!,
          defaultAccess: uiPermissionToAccess(permission),
        });
      });
    },
    [atPath, operations, runMutation],
  );

  const updatePublicPassword = useCallback(
    async (enabled: boolean, password: string): Promise<string | undefined> => {
      if (!atPath) return undefined;
      const directPublic = findDirectPublicShare(atPath);
      if (!directPublic) return undefined;
      let trimmed = password.trim();
      if (enabled && !trimmed) {
        trimmed = generateFriendlySharePassword();
      }
      const share = findShareRecord(atPath, directPublic.shareId);
      if (!share?.updatedAt) return undefined;
      const stored = await runMutation(`public-password-${directPublic.shareId}`, async () => {
        await operations.patchShare(directPublic.shareId, {
          updatedAt: share.updatedAt!,
          password: enabled ? trimmed : null,
        });
      });
      return stored && enabled ? trimmed : undefined;
    },
    [atPath, operations, runMutation],
  );

  const regeneratePublicLink = useCallback(async (): Promise<string | undefined> => {
    if (!atPath) return undefined;
    const directPublic = findDirectPublicShare(atPath);
    if (!directPublic) return undefined;
    const share = findShareRecord(atPath, directPublic.shareId);
    const generatedPassword = share?.hasPassword ? generateFriendlySharePassword() : undefined;
    const stored = await runMutation(`public-regenerate-${directPublic.shareId}`, async () => {
      await operations.deleteShare(directPublic.shareId);
      await operations.createShare({
        path,
        kind: "public",
        defaultAccess: directPublic.defaultAccess,
        password: generatedPassword ?? null,
      });
    });
    if (!stored) return undefined;
    showSuccess(shareLabels.regeneratedLink);
    return generatedPassword;
  }, [atPath, operations, path, runMutation, showSuccess]);

  /** A fresh password for the public link (the old one stops working). */
  const regeneratePublicPassword = useCallback(async (): Promise<string | undefined> => {
    const password = await updatePublicPassword(true, "");
    if (password) showSuccess(shareLabels.regeneratedPassword);
    return password;
  }, [showSuccess, updatePublicPassword]);

  const updateGrantAccess = useCallback(
    /** True when the change was stored. */
    async (
      shareId: string,
      principal: string,
      permission: ShareUIPermission | null,
    ): Promise<boolean> => {
      if (!atPath) return false;
      const share = findShareRecord(atPath, shareId);
      if (!share?.updatedAt) return false;
      return runMutation(`grant-${shareId}-${principal}`, async () => {
        await operations.patchShare(shareId, {
          updatedAt: share.updatedAt!,
          shareWith: {
            [principal]: permission === null ? null : { access: uiPermissionToAccess(permission) },
          },
        });
      });
    },
    [atPath, operations, runMutation],
  );

  const { removeGuestInvite, inviteGuest, resendGuestInvite } = useGuestInviteMutations({
    path,
    operations,
    atPath,
    refetch,
    runMutation,
  });

  const addTeamGrant = useTeamGrantMutation({ path, operations, atPath, refetch, runMutation });

  const searchPrincipals = useCallback(
    (query: string) => operations.searchPrincipals(query),
    [operations],
  );

  const copyPublicLink = useCallback(async () => {
    showSuccess(shareLabels.copiedLink);
  }, [showSuccess]);

  const copySharePassword = useCallback(async () => {
    showSuccess(shareLabels.copiedPassword);
  }, [showSuccess]);

  return {
    busyKey,
    setPublicEnabled,
    updatePublicAccess,
    updatePublicPassword,
    regeneratePublicLink,
    regeneratePublicPassword,
    updateGrantAccess,
    removeGuestInvite,
    inviteGuest,
    resendGuestInvite,
    addTeamGrant,
    searchPrincipals,
    copyPublicLink,
    copySharePassword,
  };
}

export type ShareMutations = ReturnType<typeof useShareMutations>;

export function accessLabelForReadOnly(access: DriveShareAccess): string {
  switch (access) {
    case "full":
      return "Full access";
    case "edit":
    case "review":
      return "Can edit";
    case "comment":
      return "Can comment";
    case "view":
      return "Can view";
    default:
      return access;
  }
}
