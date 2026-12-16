import { useId, useRef, useState, type ReactNode } from "react";
import { Copy } from "lucide-react";
import { Button } from "@/button/src/button";
import { IconButton } from "@/button/src/icon-button";
import { useAppToast } from "@/hooks/use-app-toast";
import { Tag } from "@/tag/src/tag";
import { UserAvatar } from "@/user-avatar/src/user-avatar";
import { ShareAccessCard } from "@/share-ui/share-access-card";
import { ShareAccessRow } from "@/share-ui/share-access-row";
import { ShareDialogInput } from "@/share-ui/share-dialog-input";
import { shareLabels } from "@/share-ui/share-labels";
import { copyShareText, isValidGuestEmail } from "@/share-ui/share-path-utils";

/** What an invitation (or a resend) came back with. */
export type GuestInviteResult = {
  email: string;
  /** False when this workspace could not mail it: `inviteLink` then goes to the inviter. */
  mailed: boolean;
  inviteLink?: string | null;
  /** The address already has an account here: it got access, no invitation link exists. */
  existingAccount?: boolean;
};

/** One person from outside in the list. */
export type GuestInviteRow = {
  key: string;
  name: string;
  subtitle?: string;
  /** Invited and not joined yet: a neutral dot, and "Send again" when `onResend` is set. */
  pending: boolean;
  /** The address the row is about, so removing it hides that address's link notice. */
  email?: string;
  /** A control after the name, such as the access select of a Drive share. */
  trailing?: ReactNode;
  removeDisabled?: boolean;
  onRemove?: () => Promise<boolean>;
  onResend?: () => Promise<GuestInviteResult | null>;
};

export type GuestInviteSectionProps = {
  description: string;
  rows: readonly GuestInviteRow[];
  /** Sends the invitation; null when it failed (the caller already said why). */
  onInvite: (email: string) => Promise<GuestInviteResult | null>;
  /** A control between the address and Invite, such as the access for the invitee. */
  inviteControl?: ReactNode;
  removeLabel?: string;
  /** The viewer may not change who is invited: rows are read-only and there is no invite field. */
  disabled?: boolean;
  /**
   * The list is only collected for now (a Project that does not exist yet): no "sent" toast and no
   * link notice, the caller invites when it creates the thing.
   */
  staged?: boolean;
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
 * "People from outside": invite by email, then list who was invited or joined (#2840). The Drive
 * share dialog and the Project dialog (#2841) both use it; each brings its own API calls.
 */
export function GuestInviteSection({
  description,
  rows,
  onInvite,
  inviteControl,
  removeLabel = shareLabels.removeGuest,
  disabled = false,
  staged = false,
}: GuestInviteSectionProps) {
  const { showSuccess } = useAppToast();
  const addFieldId = useId();
  const [email, setEmail] = useState("");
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

  /** A sent invitation says so; one this workspace could not mail shows its link. */
  const afterInvite = (invite: GuestInviteResult | null, sentAgain: boolean) => {
    if (!invite || staged) return;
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
    if (!invite.mailed) {
      showSuccess(shareLabels.inviteNotMailed(invite.email));
      return;
    }
    showSuccess(
      sentAgain ? shareLabels.inviteResent(invite.email) : shareLabels.inviteSent(invite.email),
    );
  };

  const invite = async () => {
    const address = email.trim();
    if (!canInvite) return;
    await exclusive(async () => {
      const created = await onInvite(address);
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
      description={description}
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
            {inviteControl}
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
      {rows.map((row) => {
        const { onRemove, onResend } = row;
        return (
          <ShareAccessRow
            key={row.key}
            mark={<GuestMark name={row.name} />}
            title={row.name}
            subtitle={row.subtitle}
            titleExtra={
              <span className="share-dialog__guest-tags">
                {/* The invite status reads like a calendar RSVP: a neutral dot while no answer
                    has come, the accepted green once they joined. */}
                <Tag
                  label={row.pending ? shareLabels.invitedTag : shareLabels.acceptedTag}
                  tone={row.pending ? undefined : "success"}
                  dot
                />
              </span>
            }
            trailing={row.trailing}
            actions={
              row.pending && onResend
                ? [
                    {
                      label: shareLabels.resendInvite,
                      disabled: disabled || sending,
                      onSelect: () => {
                        void exclusive(async () => afterInvite(await onResend(), true));
                      },
                    },
                  ]
                : []
            }
            showRemove
            removeLabel={removeLabel}
            removeDisabled={disabled || !onRemove || row.removeDisabled || (row.pending && sending)}
            onRemove={
              onRemove && !disabled
                ? () => {
                    const address = row.email?.toLowerCase();
                    void exclusive(async () => {
                      const removed = await onRemove();
                      if (!removed || !address) return;
                      setExistingNotice((current) =>
                        current && current.toLowerCase() === address ? null : current,
                      );
                      setLinkNotice((current) =>
                        current && current.email.toLowerCase() === address ? null : current,
                      );
                    });
                  }
                : undefined
            }
          />
        );
      })}
    </ShareAccessCard>
  );
}
