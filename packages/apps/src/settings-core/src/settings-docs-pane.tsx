import {
  DOCS_PAPER_CHOICES,
  docsPageSetupLabels as labels,
  docsPaperLabel,
} from "@/lib/docs-page-setup-labels";
import { isDocsFormatBarPlacement } from "@/lib/docs-format-bar-placement";
import { isTextEditorPageOrientation, isTextEditorPaperChoice } from "@/lib/page-format";
import { SettingsTypographyCard } from "@/settings-core/src/settings-typography-card";
import { useSettingsDocsForm } from "@/settings-core/src/use-settings-docs-form";
import { SettingsPaneCard } from "@/settings-core/src/settings-pane-card";
import { CollectionGhostSelectTrigger } from "@/ui/collection-ghost-select";
import { FieldLabelRow } from "@/ui/field-label-row";
import { Form, FormField } from "@/ui/form";
import { Select, SelectContent, SelectItem, SelectValue } from "@/ui/select";

/**
 * Docs default page setup: the paper and orientation new documents start with. Stored on
 * this browser, not on the account; a document's own Page setup overrides it.
 */
export function SettingsDocsPane() {
  const controller = useSettingsDocsForm();
  const { form } = controller;
  const format = form.watch("format");
  return (
    <Form {...form}>
      <SettingsPaneCard>
        <FormField
          control={form.control}
          name="format"
          render={({ field }) => (
            <FieldLabelRow
              layout="inline"
              label={labels.settingsPaper}
              description={labels.settingsPaperDescription}
            >
              <Select
                value={field.value}
                onValueChange={(value) => {
                  if (isTextEditorPaperChoice(value)) field.onChange(value);
                }}
              >
                <CollectionGhostSelectTrigger
                  aria-label={labels.settingsPaper}
                  label={<SelectValue />}
                />
                <SelectContent align="end">
                  {DOCS_PAPER_CHOICES.map((choice) => (
                    <SelectItem key={choice} value={choice}>
                      {docsPaperLabel(choice)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </FieldLabelRow>
          )}
        />
        <FormField
          control={form.control}
          name="orientation"
          render={({ field }) => (
            <FieldLabelRow
              layout="inline"
              label={labels.settingsOrientation}
              description={labels.settingsOrientationDescription}
            >
              <Select
                value={field.value}
                disabled={format === "none"}
                onValueChange={(value) => {
                  if (isTextEditorPageOrientation(value)) field.onChange(value);
                }}
              >
                <CollectionGhostSelectTrigger
                  aria-label={labels.settingsOrientation}
                  label={<SelectValue />}
                  disabled={format === "none"}
                />
                <SelectContent align="end">
                  <SelectItem value="portrait">{labels.pageOrientationPortrait}</SelectItem>
                  <SelectItem value="landscape">{labels.pageOrientationLandscape}</SelectItem>
                </SelectContent>
              </Select>
            </FieldLabelRow>
          )}
        />
        <FormField
          control={form.control}
          name="formatBar"
          render={({ field }) => (
            <FieldLabelRow
              layout="inline"
              label={labels.settingsFormatBar}
              description={labels.settingsFormatBarDescription}
            >
              <Select
                value={field.value}
                onValueChange={(value) => {
                  if (isDocsFormatBarPlacement(value)) field.onChange(value);
                }}
              >
                <CollectionGhostSelectTrigger
                  aria-label={labels.settingsFormatBar}
                  label={<SelectValue />}
                />
                <SelectContent align="end">
                  <SelectItem value="top">{labels.settingsFormatBarTop}</SelectItem>
                  <SelectItem value="selection">{labels.settingsFormatBarSelection}</SelectItem>
                </SelectContent>
              </Select>
            </FieldLabelRow>
          )}
        />
      </SettingsPaneCard>
      <SettingsTypographyCard control={form.control} />
    </Form>
  );
}
