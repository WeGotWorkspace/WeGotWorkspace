import { useState, type ComponentProps } from "react";
import { EllipsisVertical } from "lucide-react";
import { Button } from "@/button/src/button";
import { IconButton } from "@/button/src/icon-button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/ui/dropdown-menu";
import {
  defaultMailAccountId,
  mailPrefsLabels as T,
  type MailRemoteImages,
} from "@/lib/mail-prefs";
import { defaultMailImageSenders } from "@/lib/api/wgw/mail-image-senders";
import { defaultMailSignatures } from "@/lib/api/wgw/mail-signatures";
import { useAppToast } from "@/hooks/use-app-toast";
import {
  useMailSignatures,
  type MailSignature,
  type MailSignatures,
} from "@/lib/mail/mail-signatures";
import type { MailAccount, MailImageSenders } from "@/lib/models/mail-types";
import { SettingsMailImageSendersDialog } from "@/settings-core/src/settings-mail-image-senders";
import {
  mailboxName,
  newMailSignature,
  SettingsMailSignatures,
} from "@/settings-core/src/settings-mail-signatures";
import { useSettingsMailAccounts } from "@/settings-core/src/use-settings-mail-accounts";
import { SettingsPaneCard } from "@/settings-core/src/settings-pane-card";
import { useSettingsMailForm } from "@/settings-core/src/use-settings-mail-form";
import { CollectionGhostSelectTrigger } from "@/ui/collection-ghost-select";
import { FieldLabelRow } from "@/ui/field-label-row";
import { Form, FormField } from "@/ui/form";
import { Select, SelectContent, SelectItem, SelectValue } from "@/ui/select";
import { Switch } from "@/ui/switch";

const isRemoteImages = (value: string): value is MailRemoteImages =>
  value === "never" || value === "ask" || value === "always";

/**
 * Device settings for Mail: the default mailbox (with more than one), conversations, remote images (and the senders whose images always
 * load, a list kept on the server), then Signatures: any number, each for the mailboxes you pick, kept in your account.
 */
export function SettingsMailPane({
  accounts: givenAccounts,
  imageSenders,
  signatures,
  continued = false,
}: {
  /** Stories and tests; the app reads the mailboxes from the JMAP session. */
  accounts?: readonly MailAccount[];
  /** Stories and tests; the app uses the list Mail shares. */
  imageSenders?: MailImageSenders;
  /** Stories and tests; the app uses the list Mail shares. */
  signatures?: MailSignatures;
  /** Carries on the card above (the mailboxes in Settings → Mail). */
  continued?: boolean;
}) {
  const controller = useSettingsMailForm();
  // Signatures show once the mailboxes are known (not offline before a first read).
  const accounts = useSettingsMailAccounts(givenAccounts) ?? [];
  const [senders] = useState(() => imageSenders ?? defaultMailImageSenders());
  const [signatureStore] = useState(() => signatures ?? defaultMailSignatures());
  // Offline-first: changes show at once and sync when the server can be reached.
  const {
    signatures: signatureList,
    pendingIds,
    failedIds,
    renamed,
  } = useMailSignatures(signatureStore);
  const { showError } = useAppToast();
  const saveSignatures = (next: MailSignature[]) => {
    signatureStore.save(next).catch(() => showError(T.signaturesSaveError));
  };
  const { control } = controller.form;
  const [sendersOpen, setSendersOpen] = useState(false);
  const [editing, setEditing] =
    useState<ComponentProps<typeof SettingsMailSignatures>["editing"]>(null);
  return (
    <Form {...controller.form}>
      <SettingsPaneCard continued={continued}>
        {accounts.length > 1 ? (
          <FormField
            control={control}
            name="defaultAccountId"
            render={({ field }) => (
              <FieldLabelRow
                layout="inline"
                label={T.defaultMailbox}
                description={T.defaultMailboxHint}
              >
                <Select
                  value={defaultMailAccountId({ defaultAccountId: field.value }, accounts) ?? ""}
                  onValueChange={field.onChange}
                >
                  <CollectionGhostSelectTrigger
                    aria-label={T.defaultMailbox}
                    label={<SelectValue />}
                  />
                  <SelectContent>
                    {accounts.map((account) => (
                      <SelectItem key={account.id} value={account.id}>
                        {mailboxName(account)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </FieldLabelRow>
            )}
          />
        ) : null}
        <FormField
          control={control}
          name="threaded"
          render={({ field }) => (
            <FieldLabelRow
              layout="inline"
              label={T.threaded}
              description={T.threadedHint}
              htmlFor="mail-threaded"
            >
              <Switch id="mail-threaded" checked={field.value} onCheckedChange={field.onChange} />
            </FieldLabelRow>
          )}
        />
        <FormField
          control={control}
          name="remoteImages"
          render={({ field }) => (
            <FieldLabelRow layout="inline" label={T.remoteImages} description={T.remoteImagesHint}>
              <span className="settings-mail-image-senders__control">
                <Select
                  value={field.value}
                  onValueChange={(value) => {
                    if (isRemoteImages(value)) field.onChange(value);
                  }}
                >
                  <CollectionGhostSelectTrigger
                    aria-label={T.remoteImages}
                    label={<SelectValue />}
                  />
                  <SelectContent align="end">
                    <SelectItem value="never">{T.remoteNever}</SelectItem>
                    <SelectItem value="ask">{T.remoteAsk}</SelectItem>
                    <SelectItem value="always">{T.remoteAlways}</SelectItem>
                  </SelectContent>
                </Select>
                {/* The sender list only counts with Ask: Never and Always treat every sender alike. */}
                {field.value === "ask" ? (
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <IconButton
                        type="button"
                        variant="ghost"
                        label={T.remoteImagesMore}
                        icon={<EllipsisVertical aria-hidden />}
                      />
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                      <DropdownMenuItem onSelect={() => setSendersOpen(true)}>
                        {T.imageSendersOpen}
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                ) : null}
              </span>
            </FieldLabelRow>
          )}
        />
        <SettingsMailImageSendersDialog
          open={sendersOpen}
          onOpenChange={setSendersOpen}
          store={senders}
        />
      </SettingsPaneCard>
      <SettingsPaneCard
        title={T.signatures}
        action={
          <Button
            type="button"
            variant="outline"
            size="sm"
            label={T.signatureNew}
            onClick={() =>
              setEditing({ signature: newMailSignature(signatureList, accounts), isNew: true })
            }
          />
        }
      >
        <SettingsMailSignatures
          value={signatureList}
          onChange={saveSignatures}
          accounts={accounts}
          editing={editing}
          onEditingChange={setEditing}
          pendingIds={pendingIds}
          failedIds={failedIds}
          renamed={renamed}
        />
        <FormField
          control={control}
          name="signReplies"
          render={({ field }) => (
            <FieldLabelRow
              layout="inline"
              label={T.signReplies}
              description={T.signRepliesHint}
              htmlFor="mail-sign-replies"
            >
              <Switch
                id="mail-sign-replies"
                checked={field.value}
                onCheckedChange={field.onChange}
              />
            </FieldLabelRow>
          )}
        />
      </SettingsPaneCard>
    </Form>
  );
}
