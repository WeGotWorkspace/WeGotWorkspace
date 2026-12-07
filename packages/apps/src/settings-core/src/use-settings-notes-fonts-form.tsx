import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { isDocsFont, isDocsLineHeight, type DocsFont, type DocsLineHeight } from "@/lib/docs-fonts";
import { readNotesFonts, subscribeNotesFonts, writeNotesFonts } from "@/lib/notes-fonts";
import { useSettingsPrefsForm } from "@/settings-core/src/use-settings-prefs-form";

export const settingsNotesFontsFormSchema = z.object({
  headingFont: z.custom<DocsFont>(isDocsFont),
  bodyFont: z.custom<DocsFont>(isDocsFont),
  bodyLineHeight: z.custom<DocsLineHeight>(isDocsLineHeight),
});

export type SettingsNotesFontsFormValues = z.infer<typeof settingsNotesFontsFormSchema>;

const resolver = zodResolver(settingsNotesFontsFormSchema);

function read(): SettingsNotesFontsFormValues {
  const fonts = readNotesFonts();
  return {
    headingFont: fonts.headings,
    bodyFont: fonts.body,
    bodyLineHeight: fonts.bodyLineHeight,
  };
}

function write({ headingFont, bodyFont, bodyLineHeight }: SettingsNotesFontsFormValues): boolean {
  return writeNotesFonts({ headings: headingFont, body: bodyFont, bodyLineHeight });
}

/** Notes typography: the faces and line height every note reads in, on this device. */
export function useSettingsNotesFontsForm() {
  return useSettingsPrefsForm<SettingsNotesFontsFormValues>({
    resolver,
    read,
    write,
    subscribe: subscribeNotesFonts,
    saved: { panelId: "notes", sliceId: "notes-typography" },
    saveError: "Could not save the typography. Try again.",
  });
}
