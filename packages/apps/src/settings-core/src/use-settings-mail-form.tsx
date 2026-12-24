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
  threaded: z.boolean(),
  remoteImages: z.enum(["never", "ask", "always"]),
  // `z.custom`, not `z.record`: the entry bundle already carries it, and record would add ~1 KiB.
  signatures: z.custom<Record<string, string>>(
    (value) =>
      !!value &&
      typeof value === "object" &&
      Object.values(value).every((text) => typeof text === "string"),
  ),
  signReplies: z.boolean(),
});

export type SettingsMailFormValues = z.infer<typeof settingsMailFormSchema>;

const resolver = zodResolver(settingsMailFormSchema);

/** Mail settings of this device: list grouping, images and signatures. */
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
