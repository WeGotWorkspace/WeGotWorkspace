import { meetLowDataLabels } from "@/lib/meet-low-data";
import { isMeetThreadDisplay, meetThreadDisplayLabels } from "@/lib/meet-thread-display";
import { SettingsPrefsFormPane } from "@/settings-core/src/settings-prefs-form-pane";
import { useSettingsMeetForm } from "@/settings-core/src/use-settings-meet-form";
import { FieldLabelRow } from "@/ui/field-label-row";
import { FormField } from "@/ui/form";
import { CollectionGhostSelectTrigger } from "@/ui/collection-ghost-select";
import { Select, SelectContent, SelectItem, SelectValue } from "@/ui/select";
import { Switch } from "@/ui/switch";

/** Device settings for Meet. Stored on this browser, not on the account. */
export function SettingsMeetPane() {
  const controller = useSettingsMeetForm();
  return (
    <SettingsPrefsFormPane controller={controller}>
      <FormField
        control={controller.form.control}
        name="lowData"
        render={({ field }) => (
          <FieldLabelRow
            layout="inline"
            label={meetLowDataLabels.mode}
            description={meetLowDataLabels.hint}
            htmlFor="meet-low-data"
          >
            <Switch id="meet-low-data" checked={field.value} onCheckedChange={field.onChange} />
          </FieldLabelRow>
        )}
      />
      <FormField
        control={controller.form.control}
        name="threadDisplay"
        render={({ field }) => (
          <FieldLabelRow
            layout="inline"
            label={meetThreadDisplayLabels.label}
            description={meetThreadDisplayLabels.hint}
          >
            <Select
              value={field.value}
              onValueChange={(value) => {
                if (isMeetThreadDisplay(value)) field.onChange(value);
              }}
            >
              <CollectionGhostSelectTrigger
                aria-label={meetThreadDisplayLabels.label}
                label={<SelectValue />}
              />
              <SelectContent align="end">
                <SelectItem value="panel">{meetThreadDisplayLabels.panel}</SelectItem>
                <SelectItem value="inline">{meetThreadDisplayLabels.inline}</SelectItem>
              </SelectContent>
            </Select>
          </FieldLabelRow>
        )}
      />
    </SettingsPrefsFormPane>
  );
}
