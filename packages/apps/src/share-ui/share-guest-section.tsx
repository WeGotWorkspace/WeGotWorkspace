import { useMemo, useState } from "react";
import type { DriveShareAtPath } from "@wgw/openapi-types/drive-types";
import {
  accessToUIPermission,
  GUEST_SHARE_UI_PERMISSIONS,
  type ShareUIPermission,
} from "@/lib/sharing/share-access-map";
import { GuestInviteSection, type GuestInviteRow } from "@/share-ui/guest-invite-section";
import { shareLabels } from "@/share-ui/share-labels";
import { isExternalGrant } from "@/share-ui/share-path-utils";
import { SharePermissionSelect } from "@/share-ui/share-permission-select";
import type { ShareMutations } from "@/share-ui/use-share-mutations";

type ShareGuestSectionProps = {
  atPath: DriveShareAtPath;
  mutations: ShareMutations;
  /** The viewer may not change sharing: rows are read-only and there is no invite field. */
  disabled?: boolean;
};

/**
 * Invite people from outside to a file or folder by email, and list who was invited or joined
 * (#2840). Invited people are guests: they sign in with an email link and see only what is
 * shared with them. The section itself is {@link GuestInviteSection}, shared with the Project
 * dialog; this adds the access a guest gets.
 */
export function ShareGuestSection({ atPath, mutations, disabled = false }: ShareGuestSectionProps) {
  const [permission, setPermission] = useState<ShareUIPermission>("edit");

  const displayNames = useMemo(
    () => new Map(atPath.memberAccess.map((member) => [member.username, member.displayName])),
    [atPath.memberAccess],
  );

  const rows = useMemo<GuestInviteRow[]>(
    () =>
      atPath.effectiveGrants
        .filter((grant) => isExternalGrant(grant))
        .map((grant) => {
          const pending = grant.status === "pending";
          const removal = grant.source.inherited ? undefined : grant.removal;
          const name = pending
            ? grant.principal
            : (displayNames.get(grant.principal) ?? grant.invitedEmail ?? grant.principal);
          const canChange = !disabled && !pending && Boolean(removal?.principal);
          const inviteId = grant.inviteId;
          return {
            key: inviteId ?? grant.principal,
            name,
            subtitle: pending ? undefined : grant.invitedEmail,
            pending,
            email: grant.invitedEmail ?? grant.principal,
            trailing: (
              <SharePermissionSelect
                value={accessToUIPermission(grant.access) ?? "view"}
                permissions={GUEST_SHARE_UI_PERMISSIONS}
                disabled={!canChange}
                onChange={(next) => {
                  if (next === "none" || !removal?.principal) return;
                  void mutations.updateGrantAccess(removal.shareId, removal.principal, next);
                }}
              />
            ),
            onResend:
              pending && removal && inviteId
                ? () => mutations.resendGuestInvite(removal.shareId, inviteId)
                : undefined,
            onRemove: !removal
              ? undefined
              : pending && inviteId
                ? () => mutations.removeGuestInvite(removal.shareId, inviteId)
                : removal.principal
                  ? async () => {
                      await mutations.updateGrantAccess(removal.shareId, removal.principal!, null);
                      return true;
                    }
                  : undefined,
          };
        }),
    [atPath.effectiveGrants, disabled, displayNames, mutations],
  );

  return (
    <GuestInviteSection
      description={shareLabels.guestSectionHint}
      rows={rows}
      disabled={disabled}
      onInvite={(email) => mutations.inviteGuest(email, permission)}
      inviteControl={
        <SharePermissionSelect
          value={permission}
          permissions={GUEST_SHARE_UI_PERMISSIONS}
          title={shareLabels.invitePermissionLabel}
          onChange={(next) => {
            if (next !== "none") setPermission(next);
          }}
        />
      }
    />
  );
}
