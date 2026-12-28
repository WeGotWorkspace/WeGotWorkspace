import { useCallback, useEffect, useState } from "react";
import { useAppToast } from "@/hooks/use-app-toast";
import { useConfirmDialog } from "@/hooks/use-confirm-dialog";
import type { MailSessionAccount } from "@/lib/api/wgw/mail-jmap-mapping";
import { formatBytesCompact } from "@/lib/files/file-name-utils";
import { readOfflineUsername } from "@/lib/offline/core/offline-account";
import {
  MAIL_FULL_WINDOWS,
  MAIL_PREVIEW_WINDOWS,
  mailWindows,
  setMailWindows,
  storagePolicy,
  type MailWindows,
} from "@/lib/offline/core/storage-policy";
import { useStoragePolicyState } from "@/lib/offline/core/use-storage-policy-state";
import {
  countOutsideMailWindows,
  measureMailStore,
  pruneMailWindows,
  readMailAccounts,
  type MailStoredSize,
} from "@/lib/offline/mail/mail-offline-store";
import { MAIL_DOMAIN } from "@/lib/offline/mail/mail-schema";
import { SettingsPaneCard } from "@/settings-core/src/settings-pane-card";
import { mailDeviceLabels as labels } from "@/settings-core/src/settings-mail-device-labels";
import { useSettingsAutosave } from "@/settings-core/src/use-settings-autosave";
import { CollectionGhostSelectTrigger } from "@/ui/collection-ghost-select";
import { FieldLabelRow } from "@/ui/field-label-row";
import { Select, SelectContent, SelectItem, SelectValue } from "@/ui/select";

type Mailbox = { account: MailSessionAccount; size: MailStoredSize };

/**
 * Settings → Mail, "On this device" (#401 chunk H): per mailbox how far back this device keeps
 * the list and the whole messages. Making a window smaller removes the older part after a
 * confirm with the exact counts; a larger one fills in the next time Mail is open.
 */
export function SettingsMailDeviceCard() {
  const state = useStoragePolicyState();
  const shared = storagePolicy("mail", state).mode === "off";
  const username = readOfflineUsername(MAIL_DOMAIN);
  const [mailboxes, setMailboxes] = useState<Mailbox[] | null>(null);
  const { confirmDialog, requestConfirm } = useConfirmDialog();
  const { showError } = useAppToast();
  const trackSave = useSettingsAutosave();

  const measure = useCallback(async () => {
    if (!username || shared) {
      setMailboxes([]);
      return;
    }
    const stored = await readMailAccounts(username);
    setMailboxes(
      await Promise.all(
        stored.map(async ({ account }) => ({
          account,
          size: await measureMailStore(username, account.id),
        })),
      ),
    );
  }, [shared, username]);
  useEffect(() => {
    void measure();
  }, [measure]);

  const change = (account: MailSessionAccount, next: MailWindows) => {
    if (!username) return;
    const apply = () =>
      void trackSave(async () => {
        setMailWindows(account.id, next);
        await pruneMailWindows(username, account.id, next);
        await measure();
      }).catch(() => showError(labels.saveFailed));
    void countOutsideMailWindows(username, account.id, next)
      .then((outside) => {
        if (outside.previews + outside.full === 0) {
          apply();
          return;
        }
        requestConfirm({
          title: labels.shrinkTitle(account.displayName || account.email),
          description: labels.shrinkDescription(outside.previews, outside.full),
          confirmLabel: labels.shrinkConfirm,
          cancelLabel: labels.cancel,
          variant: "destructive",
          onConfirm: apply,
        });
      })
      .catch(() => showError(labels.countFailed));
  };

  return (
    <>
      <SettingsPaneCard title={labels.title}>
        {shared ? (
          <p className="text-sm text-muted-foreground">{labels.shared}</p>
        ) : mailboxes !== null && mailboxes.length === 0 ? (
          <p className="text-sm text-muted-foreground">{labels.noneYet}</p>
        ) : (
          (mailboxes ?? []).map(({ account, size }) => {
            const windows = mailWindows(account.id, account.kind, state);
            const name = account.displayName || account.email;
            return (
              <div key={account.id} className="flex flex-col gap-2">
                <FieldLabelRow
                  layout="inline"
                  label={`${labels.previews}: ${name}`}
                  description={`${labels.previewsDescription} ${labels.stored(
                    size.previews,
                    size.bodies,
                    formatBytesCompact(size.bytes),
                  )}`}
                >
                  <Select
                    value={windows.previews}
                    onValueChange={(value) => {
                      const previews = MAIL_PREVIEW_WINDOWS.find((option) => option === value);
                      if (previews) change(account, { ...windows, previews });
                    }}
                  >
                    <CollectionGhostSelectTrigger
                      aria-label={`${labels.previews}: ${name}`}
                      label={<SelectValue />}
                    />
                    <SelectContent align="end">
                      {MAIL_PREVIEW_WINDOWS.map((option) => (
                        <SelectItem key={option} value={option}>
                          {labels.previewOptions[option]}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </FieldLabelRow>
                <FieldLabelRow
                  layout="inline"
                  label={`${labels.full}: ${name}`}
                  description={labels.fullDescription}
                >
                  <Select
                    value={windows.full}
                    onValueChange={(value) => {
                      const full = MAIL_FULL_WINDOWS.find((option) => option === value);
                      if (full) change(account, { ...windows, full });
                    }}
                  >
                    <CollectionGhostSelectTrigger
                      aria-label={`${labels.full}: ${name}`}
                      label={<SelectValue />}
                    />
                    <SelectContent align="end">
                      {MAIL_FULL_WINDOWS.map((option) => (
                        <SelectItem key={option} value={option}>
                          {labels.fullOptions[option]}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </FieldLabelRow>
              </div>
            );
          })
        )}
      </SettingsPaneCard>
      {confirmDialog}
    </>
  );
}
