import type { ColumnPatch } from "@/sheets-core/src/model/ops";
import type { ColumnValidation, SheetColumn } from "@/sheets-core/src/model/view";
import {
  COLUMN_TYPE_LABELS,
  COLUMN_TYPES,
  sheetsLabels,
  type SheetsLabels,
} from "@/sheets-core/src/sheets-labels";
import { sheetRefProblem } from "@/sheets-core/src/model/sheet-ref";
import type { ColumnType } from "@/sheets-core/src/ycsv/types";
import {
  parseOptionalNumber,
  SettingsGroup,
  SettingsSelectRow,
  SettingsSwitchRow,
  SettingsTextRow,
} from "./sheets-settings-fields";

export type SheetsColumnSettingsProps = {
  column: SheetColumn;
  onChange: (patch: ColumnPatch) => void;
  /** The sheet's other column refs (a ref is unique per sheet, case-insensitively). */
  otherRefs: readonly string[];
  /** Rename the ref; formulas that use it are rewritten (`renameColumn`). */
  onRename: (ref: string) => void;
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
/** The currency's own sign (€, $, CHF) for the currency options; the code when Intl has none. */
function currencySign(code: string): string {
  try {
    const part = new Intl.NumberFormat(undefined, { style: "currency", currency: code })
      .formatToParts(0)
      .find((p) => p.type === "currency");
    return part?.value ?? code;
  } catch {
    return code;
  }
}

const CURRENCY_OPTIONS = ["EUR", "USD", "GBP", "CHF", "SEK", "DKK", "NOK", "PLN"].map((code) => {
  const sign = currencySign(code);
  return { value: code, label: sign === code ? code : `${code} (${sign})` };
});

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
  otherRefs,
  onRename,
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
        <SettingsSwitchRow
          label={labels.required}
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
              placeholder={labels.allowedValuesPlaceholder}
              value={
                Array.isArray(validate.list) ? validate.list.join(", ") : (validate.list ?? "")
              }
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
              placeholder={labels.patternPlaceholder}
              value={validate.pattern ?? ""}
              onCommit={(pattern) => setValidation({ pattern: pattern || undefined })}
            />
          </>
        ) : null}
      </SettingsGroup>
    </>
  );
}
