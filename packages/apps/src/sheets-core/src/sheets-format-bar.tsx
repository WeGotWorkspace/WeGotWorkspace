import type { SheetsMerge } from "@/sheets-core/src/use-sheets-merge";
import {
  BetweenHorizontalStart,
  Bold,
  CalendarDays,
  Clock,
  ChevronDown,
  DecimalsArrowLeft,
  DecimalsArrowRight,
  Highlighter,
  Italic,
  PaintBucket,
  Snowflake,
  Strikethrough,
  Square,
  TableCellsMerge,
  Underline,
  Trash2,
  WrapText,
} from "lucide-react";
import { Button } from "@/button/src/button";
import { forwardRef, useState, type ReactNode } from "react";
import { FormatBar, FormatBarIconButton, FormatBarSeparator } from "@/format-bar/src/format-bar";
import { FormatBarMenuButton } from "@/format-bar/src/format-bar-menu-button";
import { FormatBarAlignMenu } from "@/format-bar/src/format-bar-align-menu";
import { FormatBarTooltip } from "@/format-bar/src/format-bar-tooltip";
import { DropdownMenu, type DropdownMenuEntry } from "@/menu-dropdown/src/dropdown-menu";
import {
  COLUMN_TYPE_LABELS,
  COLUMN_TYPES,
  sheetsLabels,
  type SheetsLabels,
} from "@/sheets-core/src/sheets-labels";
import type { SheetsCommands, SheetsFormatState } from "@/sheets-core/src/use-sheets-commands";
import { SwatchColorPicker } from "@/ui/swatch-color-picker";
import {
  defaultRuleLook,
  kindsForType,
  type RuleKind,
  type RulePreset,
  markIsOn,
} from "@/sheets-core/src/model/cond-format";
import { kindLabel } from "./sheets-cond-labels";
import { SheetsRuleDialog } from "./sheets-cond-rule-dialog";
import { SHEETS_COLOR_COLUMNS, SHEETS_COLORS } from "./sheets-colors";
import { CURRENCY_OPTIONS, STYLE_OPTIONS } from "./sheets-format-options";
import { SheetsNumberDialog, type SheetsNumberPrompt } from "./sheets-number-dialog";

export type SheetsFormatBarProps = {
  state: SheetsFormatState;
  commands: SheetsCommands;
  labels?: SheetsLabels;
  /** The filter buttons (#2654), before the comment button. Own view state, so any rights. */
  filter?: ReactNode;
  /** The comment button, last in the bar as in Docs. */
  comment?: ReactNode;
  /** Merge or split the selected cells; the bar shows the button when given. */
  merge?: SheetsMerge;
  /** View or comment rights: only the comment button (Docs' comment-only bar); none, no bar. */
  readOnly?: boolean;
};

const SIZE = "lg" as const;

/**
 * The Docs format pill with spreadsheet commands: number format, decimals,
 * bold / italic, alignment, freeze rows and columns, insert and delete.
 */
export function SheetsFormatBar({
  state,
  commands,
  labels = sheetsLabels,
  filter,
  comment,
  merge,
  readOnly = false,
}: SheetsFormatBarProps) {
  const type = state.column?.type ?? "string";
  const numeric = ["number", "currency", "percent"].includes(type);
  const temporal = type === "date" || type === "time" || type === "datetime";

  const typeItems: DropdownMenuEntry[] = COLUMN_TYPES.map((value) => ({
    id: value,
    label: COLUMN_TYPE_LABELS[value],
    checked: value === type,
    onClick: () => commands.setType(value),
  }));

  const [prompt, setPrompt] = useState<SheetsNumberPrompt>();
  const [ruleKind, setRuleKind] = useState<RuleKind>();

  // Conditional formatting: a condition with no value applies at once with a starting colour;
  // one that needs a value opens the dialog on it.
  const ruleKinds = kindsForType(type);
  const ruleItems: DropdownMenuEntry[] = ruleKinds.map((kind) => {
    const needsValue =
      kind === "greater" || kind === "less" || kind === "equal" || kind === "contains";
    const look = defaultRuleLook(kind);
    return {
      id: `rule-${kind}`,
      label: needsValue
        ? {
            greater: labels.ruleGreaterMenu,
            less: labels.ruleLessMenu,
            equal: labels.ruleEqualMenu,
            contains: labels.ruleContainsMenu,
          }[kind]
        : kindLabel(kind, labels),
      onClick: needsValue
        ? () => setRuleKind(kind)
        : () => commands.addRule({ preset: { kind } as RulePreset, look }),
    };
  });

  /** "0", "1", "Custom…" under a heading; a value past 1 shows on the Custom row. */
  const countItems = (
    id: string,
    heading: string,
    value: number,
    apply: (n: number) => void,
    custom: Omit<SheetsNumberPrompt, "value" | "onApply">,
  ): DropdownMenuEntry[] => [
    { type: "heading", id: `${id}-heading`, label: heading },
    { id: `${id}-0`, label: "0", checked: value === 0, onClick: () => apply(0) },
    { id: `${id}-1`, label: "1", checked: value === 1, onClick: () => apply(1) },
    {
      id: `${id}-custom`,
      label: value > 1 ? labels.customValue(value) : labels.custom,
      checked: value > 1,
      onClick: () => setPrompt({ ...custom, value: Math.max(value, 2), onApply: apply }),
    },
  ];

  // The column header row always stays on top; frozen rows are data rows under it.
  const freezeItems: DropdownMenuEntry[] = [
    ...countItems("rows", labels.freezeRows, state.frozenRows, commands.freezeRows, {
      title: labels.freezeRowsTitle,
      label: labels.freezeRowsLabel,
      description: labels.freezeRowsDescription,
      min: 0,
      max: Math.max(0, state.rowCount - 1),
    }),
    { type: "separator", id: "freeze-sep" },
    ...countItems("columns", labels.freezeColumns, state.frozenColumns, commands.freezeColumns, {
      title: labels.freezeColumnsTitle,
      label: labels.freezeColumnsLabel,
      description: labels.freezeColumnsDescription,
      min: 0,
      max: Math.max(0, state.columnCount - 1),
    }),
  ];

  const decimals = state.decimals;
  const isCustomDecimals = decimals !== undefined && decimals !== 1 && decimals !== 2;
  const decimalItems: DropdownMenuEntry[] = [
    { type: "heading", id: "decimals-heading", label: labels.decimals },
    {
      id: "auto",
      label: labels.decimalsAutomatic,
      checked: decimals === undefined,
      onClick: () => commands.setDecimals(undefined),
    },
    { id: "1", label: "1", checked: decimals === 1, onClick: () => commands.setDecimals(1) },
    { id: "2", label: "2", checked: decimals === 2, onClick: () => commands.setDecimals(2) },
    {
      id: "custom",
      label: isCustomDecimals ? labels.customValue(decimals) : labels.custom,
      checked: isCustomDecimals,
      onClick: () =>
        setPrompt({
          title: labels.decimalsCustomTitle,
          label: labels.decimalsCustomLabel,
          value: decimals ?? 3,
          min: 0,
          max: 10,
          onApply: commands.setDecimals,
        }),
    },
    { type: "separator", id: "decimals-sep" },
    {
      id: "less",
      label: labels.decreaseDecimals,
      icon: <DecimalsArrowLeft aria-hidden />,
      // Stays open: step a few times in a row.
      keepOpen: true,
      onClick: () => commands.changeDecimals(-1),
    },
    {
      id: "more",
      label: labels.increaseDecimals,
      icon: <DecimalsArrowRight aria-hidden />,
      keepOpen: true,
      onClick: () => commands.changeDecimals(1),
    },
  ];

  // The format menu follows the column's type; text and yes/no have nothing to format.
  const column = state.column;
  const styleItems = (id: "dateStyle" | "timeStyle", heading: string): DropdownMenuEntry[] => [
    { type: "heading", id: `${id}-heading`, label: heading },
    ...STYLE_OPTIONS.map((option) => ({
      id: `${id}-${option.value}`,
      label: option.label,
      checked: (column?.[id] ?? "short") === option.value,
      onClick: () => commands.setFormat({ [id]: option.value }),
    })),
  ];
  const currencyItems: DropdownMenuEntry[] =
    type === "currency"
      ? [
          { type: "heading", id: "currency-heading", label: labels.currency },
          ...CURRENCY_OPTIONS.map((option) => ({
            id: `currency-${option.value}`,
            label: option.label,
            checked: (column?.currency ?? "EUR") === option.value,
            onClick: () => commands.setFormat({ currency: option.value }),
          })),
          { type: "separator", id: "currency-sep" },
        ]
      : [];
  const formatItems: DropdownMenuEntry[] | null = numeric
    ? [...currencyItems, ...decimalItems]
    : type === "date"
      ? styleItems("dateStyle", labels.dateStyle)
      : type === "time"
        ? styleItems("timeStyle", labels.timeStyle)
        : type === "datetime"
          ? [
              ...styleItems("dateStyle", labels.dateStyle),
              { type: "separator", id: "datetime-sep" },
              ...styleItems("timeStyle", labels.timeStyle),
            ]
          : null;
  const formatLabel = numeric
    ? type === "currency"
      ? labels.currencyFormat
      : labels.decimals
    : type === "time"
      ? labels.timeStyle
      : labels.dateTimeFormat;
  const FormatIcon = numeric ? DecimalsArrowRight : type === "time" ? Clock : CalendarDays;
  const formatActive = numeric
    ? decimals !== undefined || (type === "currency" && (column?.currency ?? "EUR") !== "EUR")
    : temporal && Boolean(column?.dateStyle || column?.timeStyle);

  // The trigger shows the alignment the cell has now, its type default included.
  const align = state.style.align;

  const insertItems: DropdownMenuEntry[] = [
    { id: "row-above", label: labels.insertRowAbove, onClick: () => commands.insertRows("above") },
    { id: "row-below", label: labels.insertRowBelow, onClick: () => commands.insertRows("below") },
    { type: "separator", id: "insert-sep" },
    {
      id: "col-left",
      label: labels.insertColumnLeft,
      onClick: () => commands.insertColumns("left"),
    },
    {
      id: "col-right",
      label: labels.insertColumnRight,
      onClick: () => commands.insertColumns("right"),
    },
  ];

  const deleteItems: DropdownMenuEntry[] = [
    {
      id: "rows",
      label: labels.deleteRow(state.rowSpan),
      severity: "danger",
      onClick: commands.deleteRows,
    },
    {
      id: "cols",
      label: labels.deleteColumn(state.colSpan),
      severity: "danger",
      onClick: commands.deleteColumns,
    },
  ];

  if (readOnly) {
    return comment || filter ? (
      <FormatBar label={labels.formatBar} size={SIZE} className="sheets-format-bar format-bar--top">
        {filter}
        {comment}
      </FormatBar>
    ) : null;
  }

  return (
    <FormatBar label={labels.formatBar} size={SIZE} className="sheets-format-bar format-bar--top">
      <DropdownMenu trigger={<TypeButton type={type} labels={labels} />} items={typeItems} />
      {formatItems ? (
        <DropdownMenu
          trigger={
            <FormatBarMenuButton
              size={SIZE}
              label={formatLabel}
              icon={<FormatIcon aria-hidden />}
              active={formatActive}
            />
          }
          items={formatItems}
        />
      ) : null}
      <FormatBarSeparator />
      <FormatBarIconButton
        size={SIZE}
        toggle
        label={labels.bold}
        icon={<Bold aria-hidden />}
        active={
          Boolean(state.style.bold) ||
          markIsOn(state.column?.styleFormulas?.bold, state.column?.ref ?? "")
        }
        onClick={() => commands.toggleStyle("bold")}
      />
      <FormatBarIconButton
        size={SIZE}
        toggle
        label={labels.italic}
        icon={<Italic aria-hidden />}
        active={
          Boolean(state.style.italic) ||
          markIsOn(state.column?.styleFormulas?.italic, state.column?.ref ?? "")
        }
        onClick={() => commands.toggleStyle("italic")}
      />
      <FormatBarIconButton
        size={SIZE}
        toggle
        label={labels.underline}
        icon={<Underline aria-hidden />}
        active={
          Boolean(state.style.underline) ||
          markIsOn(state.column?.styleFormulas?.underline, state.column?.ref ?? "")
        }
        onClick={() => commands.toggleStyle("underline")}
      />
      <FormatBarIconButton
        size={SIZE}
        toggle
        label={labels.strikethrough}
        icon={<Strikethrough aria-hidden />}
        active={
          Boolean(state.style.strikethrough) ||
          markIsOn(state.column?.styleFormulas?.strikethrough, state.column?.ref ?? "")
        }
        onClick={() => commands.toggleStyle("strikethrough")}
      />
      <FormatBarSeparator />
      <SwatchColorPicker
        value={state.style.fill ?? ""}
        onChange={(hex) => commands.setColor("fill", hex)}
        colorLabel={labels.fillColor}
        swatches={SHEETS_COLORS}
        columns={SHEETS_COLOR_COLUMNS}
        clear={{ label: labels.noFill, onClear: () => commands.setColor("fill", undefined) }}
        align="start"
      >
        <FormatBarMenuButton
          size={SIZE}
          label={labels.fillColor}
          icon={<ColorIcon icon={<PaintBucket aria-hidden />} hex={state.style.fill} />}
        />
      </SwatchColorPicker>
      <SwatchColorPicker
        value={state.style.color ?? ""}
        onChange={(hex) => commands.setColor("color", hex)}
        colorLabel={labels.textColor}
        swatches={SHEETS_COLORS}
        columns={SHEETS_COLOR_COLUMNS}
        clear={{
          label: labels.automaticColor,
          onClear: () => commands.setColor("color", undefined),
        }}
        align="start"
      >
        <FormatBarMenuButton
          size={SIZE}
          label={labels.textColor}
          icon={<ColorIcon icon={<LetterA />} hex={state.style.color} />}
        />
      </SwatchColorPicker>
      <FormatBarIconButton
        size={SIZE}
        toggle
        label={labels.border}
        icon={<Square aria-hidden className="sheets-format-bar__border-icon" />}
        active={Boolean(state.style.border)}
        onClick={() => commands.toggleStyle("border")}
      />
      <FormatBarIconButton
        size={SIZE}
        toggle
        label={labels.wrapText}
        icon={<WrapText aria-hidden />}
        active={Boolean(state.style.wrap)}
        onClick={() => commands.toggleStyle("wrap")}
      />
      <DropdownMenu
        trigger={
          <FormatBarMenuButton
            size={SIZE}
            label={labels.conditionalFormatting}
            icon={<Highlighter aria-hidden />}
            active={Boolean(
              state.column?.styleFormulas?.fill || state.column?.styleFormulas?.color,
            )}
          />
        }
        items={ruleItems}
      />
      <FormatBarSeparator />
      <FormatBarAlignMenu
        size={SIZE}
        value={align}
        fallback={numeric ? "right" : "left"}
        auto
        labels={{
          menu: labels.align,
          auto: labels.alignAuto,
          left: labels.alignLeft,
          center: labels.alignCenter,
          right: labels.alignRight,
        }}
        onChange={commands.setAlign}
      />
      {merge ? (
        <>
          <FormatBarIconButton
            size={SIZE}
            toggle
            label={merge.merged ? labels.unmergeCells : labels.mergeCells}
            icon={<TableCellsMerge aria-hidden />}
            active={merge.merged}
            disabled={!merge.enabled}
            onClick={merge.toggle}
          />
          {merge.dialog}
        </>
      ) : null}
      <FormatBarSeparator />
      <DropdownMenu
        trigger={
          <FormatBarMenuButton
            size={SIZE}
            label={labels.freeze}
            icon={<Snowflake aria-hidden />}
            active={state.frozenRows > 0 || state.frozenColumns > 0}
          />
        }
        items={freezeItems}
      />
      <DropdownMenu
        trigger={
          <FormatBarMenuButton
            size={SIZE}
            label={labels.insert}
            icon={<BetweenHorizontalStart aria-hidden />}
          />
        }
        items={insertItems}
      />
      <DropdownMenu
        trigger={
          <FormatBarMenuButton size={SIZE} label={labels.remove} icon={<Trash2 aria-hidden />} />
        }
        items={deleteItems}
        align="end"
      />
      {filter || comment ? (
        <>
          <FormatBarSeparator />
          {filter}
          {comment}
        </>
      ) : null}
      <SheetsRuleDialog
        kind={ruleKind}
        kinds={ruleKinds}
        columnType={state.column?.type}
        onApply={commands.addRule}
        onClose={() => setRuleKind(undefined)}
        labels={labels}
      />
      <SheetsNumberDialog prompt={prompt} onClose={() => setPrompt(undefined)} labels={labels} />
    </FormatBar>
  );
}

/** The column type trigger: its name as the label, "Number format" as the tooltip. */
const TypeButton = forwardRef<
  HTMLButtonElement,
  { type: keyof typeof COLUMN_TYPE_LABELS; labels: SheetsLabels }
>(function TypeButton({ type, labels, ...props }, ref) {
  return (
    <FormatBarTooltip label={labels.numberFormat}>
      <Button
        ref={ref}
        size={SIZE}
        variant="outline"
        className="sheets-format-bar__type"
        aria-label={`${COLUMN_TYPE_LABELS[type]}, ${labels.numberFormat}`}
        label={COLUMN_TYPE_LABELS[type]}
        trailingIcon={<ChevronDown aria-hidden />}
        {...props}
      />
    </FormatBarTooltip>
  );
});

/** A colour command's icon with the current colour as a bar underneath. */
function ColorIcon({ icon, hex }: { icon: ReactNode; hex: string | undefined }) {
  return (
    <span className="sheets-color-icon" aria-hidden>
      {icon}
      <span
        className="sheets-color-icon__bar"
        style={hex ? { background: hex } : undefined}
        data-empty={hex ? undefined : "true"}
      />
    </span>
  );
}

/** Lucide's Baseline without its underline: the colour bar under it does that job. */
function LetterA() {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      // Shifted down 2: without the underline the letter would sit high in the box.
      viewBox="0 -2 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <path d="m6 16 6-12 6 12" />
      <path d="M8 12h8" />
    </svg>
  );
}
