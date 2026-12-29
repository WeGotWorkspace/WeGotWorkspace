import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import {
  mailPrefsLabels,
  readMailPrefs,
  subscribeMailPrefs,
  writeMailPrefs,
  type MailPrefs,
} from "@/lib/mail-prefs";
import { useSettingsPrefsForm } from "@/settings-core/src/use-settings-prefs-form";

export const settingsMailFormSchema = z.object({
  defaultAccountId: z.string().nullable(),
  threaded: z.boolean(),
  remoteImages: z.enum(["never", "ask", "always"]),
  signReplies: z.boolean(),
});

export type SettingsMailFormValues = z.infer<typeof settingsMailFormSchema>;

const resolver = zodResolver(settingsMailFormSchema);

/** Mail settings of this device: default mailbox, list grouping, images, signing replies. */
export function useSettingsMailForm() {
  return useSettingsPrefsForm<SettingsMailFormValues>({
    resolver,
    read: (): MailPrefs => readMailPrefs(),
    write: (values) => writeMailPrefs(values),
    subscribe: subscribeMailPrefs,
    saved: { panelId: "mail", sliceId: "mail-device" },
    saveError: mailPrefsLabels.saveError,
  });
}
