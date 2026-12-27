import { useState } from "react";
import { useWatch } from "react-hook-form";
import { mailPrefsLabels as T, type MailRemoteImages } from "@/lib/mail-prefs";
import { defaultMailImageSenders } from "@/lib/api/wgw/mail-image-senders";
import type { MailAccount, MailImageSenders } from "@/lib/models/mail-types";
import { SettingsMailImageSenders } from "@/settings-core/src/settings-mail-image-senders";
import { useSettingsMailAccounts } from "@/settings-core/src/use-settings-mail-accounts";
import { SettingsPrefsFormPane } from "@/settings-core/src/settings-prefs-form-pane";
import { useSettingsMailForm } from "@/settings-core/src/use-settings-mail-form";
import { CollectionGhostSelectTrigger } from "@/ui/collection-ghost-select";
import { FieldLabelRow } from "@/ui/field-label-row";
import { FormField } from "@/ui/form";
import { Select, SelectContent, SelectItem, SelectValue } from "@/ui/select";
import { Switch } from "@/ui/switch";
import { Textarea } from "@/ui/textarea";

const isRemoteImages = (value: string): value is MailRemoteImages =>
  value === "never" || value === "ask" || value === "always";

/**
 * Device settings for Mail: conversations, remote images (and the senders whose images always
 * load, a list kept on the server) and one signature per account.
 */
export function SettingsMailPane({
  accounts: givenAccounts,
  imageSenders,
  continued = false,
}: {
  /** Stories and tests; the app reads the mailboxes from the JMAP session. */
  accounts?: readonly MailAccount[];
  /** Stories and tests; the app uses the list Mail shares. */
  imageSenders?: MailImageSenders;
  /** Carries on the card above (the mailboxes in Settings → Mail). */
  continued?: boolean;
}) {
  const controller = useSettingsMailForm();
  // Signatures show once the mailboxes are known (not offline before a first read).
  const accounts = useSettingsMailAccounts(givenAccounts) ?? [];
  const [senders] = useState(() => imageSenders ?? defaultMailImageSenders());
  const { control } = controller.form;
  const remoteImages = useWatch({ control, name: "remoteImages" });
  return (
    <SettingsPrefsFormPane controller={controller} continued={continued}>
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
            <Select
              value={field.value}
              onValueChange={(value) => {
                if (isRemoteImages(value)) field.onChange(value);
              }}
            >
              <CollectionGhostSelectTrigger aria-label={T.remoteImages} label={<SelectValue />} />
              <SelectContent align="end">
                <SelectItem value="never">{T.remoteNever}</SelectItem>
                <SelectItem value="ask">{T.remoteAsk}</SelectItem>
                <SelectItem value="always">{T.remoteAlways}</SelectItem>
              </SelectContent>
            </Select>
          </FieldLabelRow>
        )}
      />
      {/* The list only counts with Ask: Never and Always load the same for every sender. */}
      {remoteImages === "ask" ? <SettingsMailImageSenders store={senders} /> : null}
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
            <Switch id="mail-sign-replies" checked={field.value} onCheckedChange={field.onChange} />
          </FieldLabelRow>
        )}
      />
      {accounts.map((account) => (
        <FormField
          key={account.id}
          control={control}
          name="signatures"
          render={({ field }) => (
            <FieldLabelRow
              layout="inline"
              fill
              label={`${T.signature}: ${account.name}`}
              description={account.address}
              htmlFor={`mail-signature-${account.id}`}
            >
              <Textarea
                id={`mail-signature-${account.id}`}
                rows={3}
                placeholder={T.signaturePlaceholder}
                value={field.value[account.id] ?? ""}
                onChange={(event) =>
                  field.onChange({ ...field.value, [account.id]: event.target.value })
                }
              />
            </FieldLabelRow>
          )}
        />
      ))}
    </SettingsPrefsFormPane>
  );
}
