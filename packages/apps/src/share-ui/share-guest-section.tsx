import { useId, useMemo, useRef, useState } from "react";
import { Copy } from "lucide-react";
import type { DriveShareAtPath, DriveShareInvite } from "@wgw/openapi-types/drive-types";
import { Button } from "@/button/src/button";
import { IconButton } from "@/button/src/icon-button";
import { useAppToast } from "@/hooks/use-app-toast";
import {
  accessToUIPermission,
  GUEST_SHARE_UI_PERMISSIONS,
  type ShareUIPermission,
} from "@/lib/sharing/share-access-map";
import { Tag } from "@/tag/src/tag";
import { UserAvatar } from "@/user-avatar/src/user-avatar";
import { ShareAccessCard } from "@/share-ui/share-access-card";
import { ShareAccessRow } from "@/share-ui/share-access-row";
import { ShareDialogInput } from "@/share-ui/share-dialog-input";
import { shareLabels } from "@/share-ui/share-labels";
import { copyShareText, isExternalGrant, isValidGuestEmail } from "@/share-ui/share-path-utils";
import { SharePermissionSelect } from "@/share-ui/share-permission-select";
import type { ShareMutations } from "@/share-ui/use-share-mutations";

type ShareGuestSectionProps = {
  atPath: DriveShareAtPath;
  mutations: ShareMutations;
  /** The viewer may not change sharing: rows are read-only and there is no invite field. */
  disabled?: boolean;
};

type InviteLinkNotice = { email: string; link: string };

function GuestMark({ name }: { name: string }) {
  return (
    <UserAvatar
      displayName={name}
      compact
      size="sm"
      variant="tint"
      className="share-dialog__guest-mark"
    />
  );
}

/**
 * Invite people from outside by email, and list who was invited or joined (#2840).
 * Invited people are guests: they sign in with an email link and see only what is
 * shared with them.
 */
export function ShareGuestSection({ atPath, mutations, disabled = false }: ShareGuestSectionProps) {
  const { showSuccess } = useAppToast();
  const addFieldId = useId();
  const [email, setEmail] = useState("");
  const [permission, setPermission] = useState<ShareUIPermission>("edit");
  const [linkNotice, setLinkNotice] = useState<InviteLinkNotice | null>(null);
  const [existingNotice, setExistingNotice] = useState<string | null>(null);
  // Set synchronously: a second invite or resend would rotate the token and
  // make the first link stop working.
  const inFlight = useRef(false);
  const [sending, setSending] = useState(false);
  const canInvite = !disabled && !sending && isValidGuestEmail(email);

  const exclusive = async (run: () => Promise<void>) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setSending(true);
    try {
      await run();
    } finally {
      inFlight.current = false;
      setSending(false);
    }
  };

  const guestGrants = useMemo(
    () => atPath.effectiveGrants.filter((grant) => isExternalGrant(grant)),
    [atPath.effectiveGrants],
  );
  const displayNames = useMemo(
    () => new Map(atPath.memberAccess.map((member) => [member.username, member.displayName])),
    [atPath.memberAccess],
  );

  /** A sent invitation says so; one this workspace could not mail shows its link. */
  const afterInvite = (invite: DriveShareInvite | null, sentAgain: boolean) => {
    if (!invite) return;
    if (invite.existingAccount) {
      setLinkNotice(null);
      setExistingNotice(invite.email);
      return;
    }
    setExistingNotice(null);
    if (!invite.mailed && invite.inviteLink) {
      setLinkNotice({ email: invite.email, link: invite.inviteLink });
      return;
    }
    setLinkNotice(null);
    showSuccess(
      sentAgain ? shareLabels.inviteResent(invite.email) : shareLabels.inviteSent(invite.email),
    );
  };

  const clearExistingNotice = (address: string) =>
    setExistingNotice((current) => (current && current.toLowerCase() === address ? null : current));

  const invite = async () => {
    const address = email.trim();
    if (!canInvite) return;
    await exclusive(async () => {
      const created = await mutations.inviteGuest(address, permission);
      if (created) setEmail("");
      afterInvite(created, false);
    });
  };

  const copyInviteLink = async () => {
    if (!linkNotice) return;
    if (await copyShareText(linkNotice.link)) showSuccess(shareLabels.copiedInviteLink);
  };

  return (
    <ShareAccessCard
      htmlFor={disabled ? undefined : addFieldId}
      title={shareLabels.guestSectionTitle}
      description={shareLabels.guestSectionHint}
      addControl={
        disabled ? null : (
          <div className="share-dialog__link-row">
            <ShareDialogInput
              id={addFieldId}
              type="email"
              value={email}
              placeholder={shareLabels.invitePlaceholder}
              onChange={(event) => setEmail(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  void invite();
                }
              }}
            />
            <SharePermissionSelect
              value={permission}
              permissions={GUEST_SHARE_UI_PERMISSIONS}
              title={shareLabels.invitePermissionLabel}
              onChange={(next) => {
                if (next !== "none") setPermission(next);
              }}
            />
            <Button
              variant="ghost"
              size="sm"
              label={shareLabels.inviteAction}
              disabled={!canInvite}
              onClick={() => void invite()}
            />
          </div>
        )
      }
      footer={
        existingNotice ? (
          <p className="share-dialog__invite-link-hint" role="status">
            {shareLabels.inviteExistingAccount(existingNotice)}
          </p>
        ) : linkNotice ? (
          <div className="share-dialog__invite-link" role="status">
            <p className="share-dialog__invite-link-hint">
              <strong>{shareLabels.inviteLinkTitle}.</strong>{" "}
              {shareLabels.inviteLinkHint(linkNotice.email)}
            </p>
            <div className="share-dialog__link-row">
              <ShareDialogInput
                readOnly
                value={linkNotice.link}
                aria-label={shareLabels.inviteLinkTitle}
                onFocus={(event) => event.currentTarget.select()}
              />
              <IconButton
                label={shareLabels.copyInviteLink}
                icon={<Copy className="size-3.5" aria-hidden />}
                size="sm"
                variant="outline"
                onClick={() => void copyInviteLink()}
              />
              <Button
                variant="outline"
                size="sm"
                label={shareLabels.dismissInviteLink}
                onClick={() => setLinkNotice(null)}
              />
            </div>
          </div>
        ) : null
      }
    >
      {guestGrants.map((grant) => {
        const pending = grant.status === "pending";
        const inherited = grant.source.inherited;
        const removal = inherited ? undefined : grant.removal;
        const name = pending
          ? grant.principal
          : (displayNames.get(grant.principal) ?? grant.invitedEmail ?? grant.principal);
        const subtitle = pending ? undefined : grant.invitedEmail;
        const uiPermission = accessToUIPermission(grant.access) ?? "view";
        const canChange = !disabled && !pending && Boolean(removal?.principal);

        return (
          <ShareAccessRow
            key={grant.inviteId ?? grant.principal}
            mark={<GuestMark name={name} />}
            title={name}
            subtitle={subtitle}
            titleExtra={
              <span className="share-dialog__guest-tags">
                {/* The invite status reads like a calendar RSVP: a neutral dot while no answer
                    has come, the accepted green once they joined. */}
                <Tag
                  label={pending ? shareLabels.invitedTag : shareLabels.acceptedTag}
                  tone={pending ? undefined : "success"}
                  dot
                />
              </span>
            }
            trailing={
              <SharePermissionSelect
                value={uiPermission}
                permissions={GUEST_SHARE_UI_PERMISSIONS}
                disabled={!canChange}
                onChange={(next) => {
                  if (next === "none" || !removal?.principal) return;
                  void mutations.updateGrantAccess(removal.shareId, removal.principal, next);
                }}
              />
            }
            actions={
              pending && removal && grant.inviteId
                ? [
                    {
                      label: shareLabels.resendInvite,
                      disabled: disabled || sending,
                      onSelect: () => {
                        void exclusive(async () => {
                          const sent = await mutations.resendGuestInvite(
                            removal.shareId,
                            grant.inviteId!,
                          );
                          afterInvite(sent, true);
                        });
                      },
                    },
                  ]
                : []
            }
            showRemove
            removeLabel={shareLabels.removeGuest}
            removeDisabled={disabled || !removal || (pending && sending)}
            onRemove={
              removal && !disabled
                ? () => {
                    if (pending && grant.inviteId) {
                      const address = (grant.invitedEmail ?? grant.principal).toLowerCase();
                      void exclusive(async () => {
                        const removed = await mutations.removeGuestInvite(
                          removal.shareId,
                          grant.inviteId!,
                        );
                        if (!removed) return;
                        clearExistingNotice(address);
                        setLinkNotice((current) =>
                          current && current.email.toLowerCase() === address ? null : current,
                        );
                      });
                      return;
                    }
                    if (removal.principal) {
                      const address = (grant.invitedEmail ?? grant.principal).toLowerCase();
                      void mutations
                        .updateGrantAccess(removal.shareId, removal.principal, null)
                        .then((removed) => {
                          if (removed) clearExistingNotice(address);
                        });
                    }
                  }
                : undefined
            }
          />
        );
      })}
    </ShareAccessCard>
  );
}
