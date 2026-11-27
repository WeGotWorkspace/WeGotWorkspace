import { Columns3, ShieldCheck } from "lucide-react";
import {
  COLUMN_TYPES,
  type ColumnType,
  type DateStyle,
  type SheetColumn,
} from "@/sheets-core/src/model/workbook-types";
import type { ColumnPatch } from "@/sheets-core/src/model/workbook-source";
import {
  COLUMN_TYPE_LABELS,
  sheetsLabels,
  type SheetsLabels,
} from "@/sheets-core/src/sheets-labels";
import {
  parseOptionalNumber,
  SettingsSectionRow,
  SettingsSelectRow,
  SettingsSwitchRow,
  SettingsTextRow,
} from "./sheets-settings-fields";

export type SheetsColumnSettingsProps = {
  column: SheetColumn;
  /** Whether the sheet has a header row: the name is then the header text. */
  hasHeader: boolean;
  onChange: (patch: ColumnPatch) => void;
  labels?: SheetsLabels;
};

const TYPE_OPTIONS = COLUMN_TYPES.map((value) => ({ value, label: COLUMN_TYPE_LABELS[value] }));
const DIGIT_OPTIONS = [
  { value: "auto", label: sheetsLabels.decimalsAuto },
  ...Array.from({ length: 7 }, (_, digits) => ({ value: String(digits), label: String(digits) })),
] as const;
const STYLE_OPTIONS: { value: DateStyle; label: string }[] = [
  { value: "short", label: "Short" },
  { value: "medium", label: "Medium" },
  { value: "long", label: "Long" },
  { value: "full", label: "Full" },
];
const CURRENCY_OPTIONS = ["EUR", "USD", "GBP", "CHF", "SEK", "DKK", "NOK", "PLN"].map((code) => ({
  value: code,
  label: code,
}));

/** The selected column's `columns[]` entry: name, ref, type, format and validation. */
export function SheetsColumnSettings({
  column,
  hasHeader,
  onChange,
  labels = sheetsLabels,
}: SheetsColumnSettingsProps) {
  const numeric =
    column.type === "number" || column.type === "currency" || column.type === "percent";
  const temporal = column.type === "date" || column.type === "datetime" || column.type === "time";
  const digits = column.format.maximumFractionDigits;
  const { validate } = column;

  return (
    <>
      <SettingsSectionRow
        label={labels.columnSection(column.name)}
        icon={<Columns3 aria-hidden />}
      />
      <SettingsTextRow
        label={labels.columnName}
        description={hasHeader ? labels.columnNameDescriptionHeader : labels.columnNameDescription}
        value={column.name}
        onCommit={(name) => onChange({ name })}
      />
      <SettingsTextRow
        label={labels.columnRef}
        description={labels.columnRefDescription}
        value={column.ref ?? ""}
        placeholder={column.name}
        onCommit={(ref) => onChange({ ref: ref.trim() || undefined })}
      />
      <SettingsSelectRow<ColumnType>
        label={labels.columnType}
        value={column.type}
        options={TYPE_OPTIONS}
        onChange={(type) => onChange({ type })}
      />
      {column.type === "currency" ? (
        <SettingsSelectRow
          label={labels.currency}
          value={column.format.currency ?? "EUR"}
          options={CURRENCY_OPTIONS}
          onChange={(currency) => onChange({ format: { ...column.format, currency } })}
        />
      ) : null}
      {numeric ? (
        <SettingsSelectRow
          label={labels.decimals}
          value={digits === undefined ? "auto" : String(digits)}
          options={DIGIT_OPTIONS}
          onChange={(value) =>
            onChange({
              format: {
                ...column.format,
                minimumFractionDigits: value === "auto" ? undefined : Number(value),
                maximumFractionDigits: value === "auto" ? undefined : Number(value),
              },
            })
          }
        />
      ) : null}
      {temporal && column.type !== "time" ? (
        <SettingsSelectRow<DateStyle>
          label={labels.dateStyle}
          value={column.format.dateStyle ?? "medium"}
          options={STYLE_OPTIONS}
          onChange={(dateStyle) => onChange({ format: { ...column.format, dateStyle } })}
        />
      ) : null}
      {temporal && column.type !== "date" ? (
        <SettingsSelectRow<DateStyle>
          label={labels.timeStyle}
          value={column.format.timeStyle ?? "short"}
          options={STYLE_OPTIONS}
          onChange={(timeStyle) => onChange({ format: { ...column.format, timeStyle } })}
        />
      ) : null}

      <SettingsSectionRow label={labels.validationSection} icon={<ShieldCheck aria-hidden />} />
      <SettingsSwitchRow
        label={labels.required}
        description={labels.requiredDescription}
        checked={Boolean(validate.required)}
        onChange={(required) =>
          onChange({ validate: { ...validate, required: required || undefined } })
        }
      />
      {numeric ? (
        <>
          <SettingsTextRow
            label={labels.minimum}
            type="number"
            value={validate.min === undefined ? "" : String(validate.min)}
            onCommit={(text) =>
              onChange({ validate: { ...validate, min: parseOptionalNumber(text) } })
            }
          />
          <SettingsTextRow
            label={labels.maximum}
            type="number"
            value={validate.max === undefined ? "" : String(validate.max)}
            onCommit={(text) =>
              onChange({ validate: { ...validate, max: parseOptionalNumber(text) } })
            }
          />
          <SettingsSwitchRow
            label={labels.wholeNumbers}
            checked={Boolean(validate.integer)}
            onChange={(integer) =>
              onChange({ validate: { ...validate, integer: integer || undefined } })
            }
          />
        </>
      ) : null}
      {column.type === "string" ? (
        <>
          <SettingsTextRow
            label={labels.allowedValues}
            description={labels.allowedValuesDescription}
            value={(validate.list ?? []).join(", ")}
            onCommit={(text) => {
              const list = text
                .split(",")
                .map((item) => item.trim())
                .filter(Boolean);
              onChange({ validate: { ...validate, list: list.length > 0 ? list : undefined } });
            }}
          />
          <SettingsTextRow
            label={labels.pattern}
            description={labels.patternDescription}
            value={validate.pattern ?? ""}
            onCommit={(pattern) =>
              onChange({ validate: { ...validate, pattern: pattern || undefined } })
            }
          />
        </>
      ) : null}
    </>
  );
}
