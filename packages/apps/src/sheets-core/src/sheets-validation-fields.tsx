import type { ColumnValidation } from "@/sheets-core/src/model/view";
import { cleanRule } from "@/sheets-core/src/model/range-rules";
import { SheetsAllowedValuesRow } from "@/sheets-core/src/sheets-allowed-values";
import { sheetsLabels, type SheetsLabels } from "@/sheets-core/src/sheets-labels";
import {
  parseOptionalNumber,
  SettingsSelectRow,
  SettingsSwitchRow,
  SettingsTextRow,
} from "./sheets-settings-fields";

export type SheetsValidationFieldsProps = {
  validate: ColumnValidation;
  /** Show the number rules (minimum, maximum, whole numbers). */
  numeric: boolean;
  /** Show the text rules (allowed values, pattern). */
  text: boolean;
  /** Names of the lists in Values & Lists, for Allowed values. */
  lists: readonly string[];
  /** The whole next rule, already cleaned of empty fields (undefined: no rule). */
  onChange: (next: ColumnValidation | undefined) => void;
  labels?: SheetsLabels;
};

/**
 * The validation rows (spec §3.3.2): the same for a column's settings and for a range of
 * cells, so both look and behave alike.
 */
export function SheetsValidationFields({
  validate,
  numeric,
  text,
  lists,
  onChange,
  labels = sheetsLabels,
}: SheetsValidationFieldsProps) {
  const range = validate.range ?? {};
  const set = (patch: ColumnValidation) => onChange(cleanRule({ ...validate, ...patch }));
  return (
    <>
      <SettingsSwitchRow
        label={labels.required}
        checked={Boolean(validate.required)}
        onChange={(required) => set({ required })}
      />
      {numeric ? (
        <>
          <SettingsTextRow
            label={labels.minimum}
            type="number"
            value={range.min === undefined ? "" : String(range.min)}
            onCommit={(value) => set({ range: { ...range, min: parseOptionalNumber(value) } })}
          />
          <SettingsTextRow
            label={labels.maximum}
            type="number"
            value={range.max === undefined ? "" : String(range.max)}
            onCommit={(value) => set({ range: { ...range, max: parseOptionalNumber(value) } })}
          />
          <SettingsSwitchRow
            label={labels.wholeNumbers}
            checked={Boolean(range.integer)}
            onChange={(integer) => set({ range: { ...range, integer } })}
          />
        </>
      ) : null}
      {text ? (
        <>
          <SheetsAllowedValuesRow
            value={validate.list}
            lists={lists}
            onChange={(list) => set({ list })}
            labels={labels}
          />
          {validate.list ? (
            <>
              <SettingsSelectRow<"only" | "warn">
                label={labels.otherValues}
                value={validate.list_warn ? "warn" : "only"}
                options={[
                  { value: "only", label: labels.otherValuesOnly },
                  { value: "warn", label: labels.otherValuesWarn },
                ]}
                onChange={(next) => set({ list_warn: next === "warn" ? true : undefined })}
              />
              <SettingsSwitchRow
                label={labels.dropdownArrow}
                checked={validate.list_arrow !== false}
                onChange={(shown) => set({ list_arrow: shown ? undefined : false })}
              />
            </>
          ) : null}
          <SettingsTextRow
            label={labels.pattern}
            placeholder={labels.patternPlaceholder}
            value={validate.pattern ?? ""}
            onCommit={(pattern) => set({ pattern: pattern || undefined })}
          />
        </>
      ) : null}
    </>
  );
}
