import { Columns3, ShieldCheck } from "lucide-react";
import type { ColumnPatch } from "@/sheets-core/src/model/ops";
import type { ColumnValidation, SheetColumn } from "@/sheets-core/src/model/view";
import {
  COLUMN_TYPE_LABELS,
  COLUMN_TYPES,
  sheetsLabels,
  type SheetsLabels,
} from "@/sheets-core/src/sheets-labels";
import type { ColumnType } from "@/sheets-core/src/ycsv/types";
import {
  parseOptionalNumber,
  SettingsSectionRow,
  SettingsSelectRow,
  SettingsSwitchRow,
  SettingsTextRow,
} from "./sheets-settings-fields";

export type SheetsColumnSettingsProps = {
  column: SheetColumn;
  onChange: (patch: ColumnPatch) => void;
  labels?: SheetsLabels;
};

type IntlStyle = NonNullable<SheetColumn["dateStyle"]>;

const TYPE_OPTIONS = COLUMN_TYPES.map((value) => ({ value, label: COLUMN_TYPE_LABELS[value] }));
const DIGIT_OPTIONS = [
  { value: "auto", label: sheetsLabels.decimalsAuto },
  ...Array.from({ length: 7 }, (_, digits) => ({ value: String(digits), label: String(digits) })),
] as const;
const STYLE_OPTIONS: { value: IntlStyle; label: string }[] = [
  { value: "short", label: "Short" },
  { value: "medium", label: "Medium" },
  { value: "long", label: "Long" },
  { value: "full", label: "Full" },
];
const CURRENCY_OPTIONS = ["EUR", "USD", "GBP", "CHF", "SEK", "DKK", "NOK", "PLN"].map((code) => ({
  value: code,
  label: code,
}));

/** Drop empty validation fields so the column def stays minimal (spec: write only what is set). */
function cleanValidation(next: ColumnValidation): ColumnValidation | undefined {
  const out: ColumnValidation = {};
  if (next.required) out.required = true;
  const range = next.range ?? {};
  const cleanRange: NonNullable<ColumnValidation["range"]> = {};
  if (range.min !== undefined) cleanRange.min = range.min;
  if (range.max !== undefined) cleanRange.max = range.max;
  if (range.integer) cleanRange.integer = true;
  if (Object.keys(cleanRange).length) out.range = cleanRange;
  if (next.list && (typeof next.list === "string" || next.list.length)) out.list = next.list;
  if (next.pattern) out.pattern = next.pattern;
  return Object.keys(out).length ? out : undefined;
}

/** The selected column's `columns[]` entry (spec §3.3): name, type, format and validation. */
export function SheetsColumnSettings({
  column,
  onChange,
  labels = sheetsLabels,
}: SheetsColumnSettingsProps) {
  const type = column.type ?? "string";
  const numeric = type === "number" || type === "currency" || type === "percent";
  const temporal = type === "date" || type === "datetime" || type === "time";
  const digits = column.maximumFractionDigits;
  const validate = column.validate ?? {};
  const range = validate.range ?? {};
  const setValidation = (patch: ColumnValidation) =>
    onChange({ rest: { validate: cleanValidation({ ...validate, ...patch }) } });
  const title = column.name || column.ref;

  return (
    <>
      <SettingsSectionRow label={labels.columnSection(title)} icon={<Columns3 aria-hidden />} />
      <SettingsTextRow
        label={labels.columnName}
        description={labels.columnNameDescription}
        value={column.name ?? ""}
        placeholder={column.ref}
        onCommit={(name) => onChange({ name: name.trim() || undefined })}
      />
      <SettingsTextRow
        label={labels.columnRef}
        description={labels.columnRefDescription}
        value={column.ref}
        disabled
        onCommit={() => undefined}
      />
      <SettingsSelectRow<ColumnType>
        label={labels.columnType}
        value={type}
        options={TYPE_OPTIONS}
        onChange={(next) =>
          onChange({
            type: next,
            rest: next === "currency" && !column.currency ? { currency: "EUR" } : {},
          })
        }
      />
      {type === "currency" ? (
        <SettingsSelectRow
          label={labels.currency}
          value={column.currency ?? "EUR"}
          options={CURRENCY_OPTIONS}
          onChange={(currency) => onChange({ rest: { currency } })}
        />
      ) : null}
      {numeric ? (
        <SettingsSelectRow
          label={labels.decimals}
          value={digits === undefined ? "auto" : String(digits)}
          options={DIGIT_OPTIONS}
          onChange={(value) => {
            const n = value === "auto" ? undefined : Number(value);
            onChange({ rest: { minimumFractionDigits: n, maximumFractionDigits: n } });
          }}
        />
      ) : null}
      {temporal && type !== "time" ? (
        <SettingsSelectRow<IntlStyle>
          label={labels.dateStyle}
          value={column.dateStyle ?? "short"}
          options={STYLE_OPTIONS}
          onChange={(dateStyle) => onChange({ rest: { dateStyle } })}
        />
      ) : null}
      {temporal && type !== "date" ? (
        <SettingsSelectRow<IntlStyle>
          label={labels.timeStyle}
          value={column.timeStyle ?? "short"}
          options={STYLE_OPTIONS}
          onChange={(timeStyle) => onChange({ rest: { timeStyle } })}
        />
      ) : null}

      <SettingsSectionRow label={labels.validationSection} icon={<ShieldCheck aria-hidden />} />
      <SettingsSwitchRow
        label={labels.required}
        description={labels.requiredDescription}
        checked={Boolean(validate.required)}
        onChange={(required) => setValidation({ required })}
      />
      {numeric ? (
        <>
          <SettingsTextRow
            label={labels.minimum}
            type="number"
            value={range.min === undefined ? "" : String(range.min)}
            onCommit={(text) =>
              setValidation({ range: { ...range, min: parseOptionalNumber(text) } })
            }
          />
          <SettingsTextRow
            label={labels.maximum}
            type="number"
            value={range.max === undefined ? "" : String(range.max)}
            onCommit={(text) =>
              setValidation({ range: { ...range, max: parseOptionalNumber(text) } })
            }
          />
          <SettingsSwitchRow
            label={labels.wholeNumbers}
            checked={Boolean(range.integer)}
            onChange={(integer) => setValidation({ range: { ...range, integer } })}
          />
        </>
      ) : null}
      {type === "string" ? (
        <>
          <SettingsTextRow
            label={labels.allowedValues}
            description={labels.allowedValuesDescription}
            value={Array.isArray(validate.list) ? validate.list.join(", ") : (validate.list ?? "")}
            onCommit={(text) => {
              const list = text
                .split(",")
                .map((item) => item.trim())
                .filter(Boolean);
              setValidation({ list: list.length ? list : undefined });
            }}
          />
          <SettingsTextRow
            label={labels.pattern}
            description={labels.patternDescription}
            value={validate.pattern ?? ""}
            onCommit={(pattern) => setValidation({ pattern: pattern || undefined })}
          />
        </>
      ) : null}
    </>
  );
}
