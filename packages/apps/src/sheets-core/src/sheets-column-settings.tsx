import type { ColumnPatch } from "@/sheets-core/src/model/ops";
import type { SheetColumn } from "@/sheets-core/src/model/view";
import {
  COLUMN_TYPE_LABELS,
  COLUMN_TYPES,
  sheetsLabels,
  type SheetsLabels,
} from "@/sheets-core/src/sheets-labels";
import { sheetRefProblem } from "@/sheets-core/src/model/sheet-ref";
import { SheetsValidationFields } from "@/sheets-core/src/sheets-validation-fields";
import { SheetsColumnRules } from "@/sheets-core/src/sheets-column-rules";
import {
  CURRENCY_OPTIONS,
  STYLE_OPTIONS,
  type IntlStyle,
} from "@/sheets-core/src/sheets-format-options";
import type { ColumnType } from "@/sheets-core/src/ycsv/types";
import { SettingsGroup, SettingsSelectRow, SettingsTextRow } from "./sheets-settings-fields";

export type SheetsColumnSettingsProps = {
  column: SheetColumn;
  onChange: (patch: ColumnPatch) => void;
  /** The sheet's other column refs (a ref is unique per sheet, case-insensitively). */
  otherRefs: readonly string[];
  /** Rename the ref; formulas that use it are rewritten (`renameColumn`). */
  onRename: (ref: string) => void;
  /** Names of the lists in Values & Lists, for Allowed values. */
  lists?: readonly string[];
  labels?: SheetsLabels;
};

const TYPE_OPTIONS = COLUMN_TYPES.map((value) => ({ value, label: COLUMN_TYPE_LABELS[value] }));
const DIGIT_OPTIONS = [
  { value: "auto", label: sheetsLabels.decimalsAuto },
  ...Array.from({ length: 7 }, (_, digits) => ({ value: String(digits), label: String(digits) })),
] as const;

/** Digits Intl shows when the column sets none, so "Automatic (2)" says what you get. */
function autoDigits(type: ColumnType, currency: string): number {
  if (type === "percent") return 0;
  if (type === "currency") {
    try {
      return (
        new Intl.NumberFormat(undefined, { style: "currency", currency }).resolvedOptions()
          .maximumFractionDigits ?? 2
      );
    } catch {
      return 2;
    }
  }
  return 3;
}

/** The selected column's `columns[]` entry (spec §3.3): name, type, format and validation. */
export function SheetsColumnSettings({
  column,
  onChange,
  otherRefs,
  onRename,
  lists = [],
  labels = sheetsLabels,
}: SheetsColumnSettingsProps) {
  const type = column.type ?? "string";
  const numeric = type === "number" || type === "currency" || type === "percent";
  const temporal = type === "date" || type === "datetime" || type === "time";
  const digits = column.maximumFractionDigits;
  const validate = column.validate ?? {};
  const title = column.name || column.ref;

  const currency = column.currency ?? "EUR";
  const digitOptions = [
    { value: "auto", label: `${labels.decimalsAutomatic} (${autoDigits(type, currency)})` },
    ...DIGIT_OPTIONS.slice(1),
  ];

  return (
    <>
      <div className="sheets-column-head">
        <h3 className="sheets-column-head__title">{title}</h3>
      </div>
      <SettingsGroup>
        <SettingsTextRow
          label={labels.columnName}
          value={column.name ?? ""}
          placeholder={column.ref}
          onCommit={(name) => onChange({ name: name.trim() || undefined })}
        />
        <SettingsTextRow
          label={labels.columnRef}
          description={labels.columnRefDescription}
          value={column.ref}
          code
          problem={(draft) => {
            const why = sheetRefProblem(draft, otherRefs);
            return why === "empty" ? labels.columnRefEmpty : why ? labels.columnRefTaken : null;
          }}
          onCommit={(ref) => onRename(ref.trim())}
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
      </SettingsGroup>
      {/* Formatting: only the types that have options (text and yes/no have none). */}
      {numeric || temporal ? (
        <SettingsGroup label={labels.formattingSection}>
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
              options={digitOptions}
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
        </SettingsGroup>
      ) : null}
      <SettingsGroup label={labels.validationSection}>
        <SheetsValidationFields
          validate={validate}
          numeric={numeric}
          text={type === "string"}
          lists={lists}
          onChange={(next) => onChange({ rest: { validate: next } })}
          labels={labels}
        />
      </SettingsGroup>
      <SheetsColumnRules column={column} onChange={onChange} labels={labels} />
    </>
  );
}
