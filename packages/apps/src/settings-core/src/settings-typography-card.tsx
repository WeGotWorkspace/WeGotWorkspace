import type { Control, FieldPath, FieldValues } from "react-hook-form";
import {
  DOCS_FONTS,
  docsFontLabel,
  docsFontLabels,
  isDocsFont,
  isDocsLineHeight,
} from "@/lib/docs-fonts";
import { SettingsPaneCard } from "@/settings-core/src/settings-pane-card";
import { CollectionGhostSelectTrigger } from "@/ui/collection-ghost-select";
import { FieldLabelRow } from "@/ui/field-label-row";
import { FormField } from "@/ui/form";
import { Select, SelectContent, SelectItem, SelectValue } from "@/ui/select";

/** The form fields every app's Typography card edits. */
export type SettingsTypographyValues = {
  headingFont: string;
  bodyFont: string;
  bodyLineHeight: string;
};

type Props<T extends FieldValues & SettingsTypographyValues> = {
  control: Control<T>;
  /** What the text is called in this app ("document", "note"), for the descriptions. */
  noun?: string;
  /** Carries on the card above (see `SettingsPaneCard`). */
  continued?: boolean;
};

/**
 * The Typography card of an app's settings: heading font, body font and body line height as
 * inline label rows. Docs and Notes share it and the choices they store (`docs-fonts`).
 */
export function SettingsTypographyCard<T extends FieldValues & SettingsTypographyValues>({
  control,
  noun = "document",
  continued,
}: Props<T>) {
  const fontField = (name: "headingFont" | "bodyFont", label: string, description: string) => (
    <FormField
      control={control}
      name={name as FieldPath<T>}
      render={({ field }) => (
        <FieldLabelRow layout="inline" label={label} description={description}>
          <Select
            value={field.value}
            onValueChange={(value) => {
              if (isDocsFont(value)) field.onChange(value);
            }}
          >
            <CollectionGhostSelectTrigger aria-label={label} label={<SelectValue />} />
            <SelectContent align="end">
              {DOCS_FONTS.map((font) => (
                <SelectItem key={font} value={font}>
                  {docsFontLabel(font)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </FieldLabelRow>
      )}
    />
  );
  return (
    <SettingsPaneCard title={docsFontLabels.settingsTypography} continued={continued}>
      {fontField(
        "headingFont",
        docsFontLabels.settingsHeadingFont,
        `The face headings read in, in every ${noun}`,
      )}
      {fontField(
        "bodyFont",
        docsFontLabels.settingsBodyFont,
        `The face text reads in, in every ${noun}`,
      )}
      <FormField
        control={control}
        name={"bodyLineHeight" as FieldPath<T>}
        render={({ field }) => (
          <FieldLabelRow
            layout="inline"
            label={docsFontLabels.settingsBodyLineHeight}
            description={docsFontLabels.settingsBodyLineHeightDescription}
          >
            <Select
              value={field.value}
              onValueChange={(value) => {
                if (isDocsLineHeight(value)) field.onChange(value);
              }}
            >
              <CollectionGhostSelectTrigger
                aria-label={docsFontLabels.settingsBodyLineHeight}
                label={<SelectValue />}
              />
              <SelectContent align="end">
                <SelectItem value="compact">{docsFontLabels.lineCompact}</SelectItem>
                <SelectItem value="comfortable">{docsFontLabels.lineComfortable}</SelectItem>
                <SelectItem value="relaxed">{docsFontLabels.lineRelaxed}</SelectItem>
              </SelectContent>
            </Select>
          </FieldLabelRow>
        )}
      />
    </SettingsPaneCard>
  );
}
